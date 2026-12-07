//! Local SGU Academic integration. The Python checkout owns portal access, while GlassUI
//! keeps an encrypted snapshot and evaluates Windows reminders even with the flyout closed.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use chrono::{Datelike, Days, NaiveDate, NaiveTime, Utc};
use chrono_tz::Asia::Ho_Chi_Minh;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Mutex;

use super::accounts;
use crate::AppState;
use crate::storage::{db::Db, secrets};

const RECORD_KEY: &str = "sgu_academic";
const REFRESH_MS: i64 = 6 * 60 * 60 * 1_000;
const CHAT_RETENTION_MS: i64 = 30 * 60 * 1_000;
const CHANGED: &str = "academic:changed";
const CHAT_CHANGED: &str = "academic:chat-changed";
const BRIDGE: &str = include_str!("sgu_bridge.py");
static SYNC: Mutex<()> = Mutex::const_new(());
static STORE: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
static CHAT: Mutex<()> = Mutex::const_new(());

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    title: String,
    date: NaiveDate,
    time: Option<NaiveTime>,
    period: Option<u32>,
    end_period: Option<u32>,
    room: String,
    campus: String,
    detail: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Schedule {
    items: Vec<Entry>,
    covered_days: Vec<NaiveDate>,
    #[serde(default)]
    week_numbers: BTreeMap<NaiveDate, u32>,
    semester: String,
}

#[derive(Deserialize, Serialize)]
struct CourseGrade {
    title: String,
    code: String,
    credits: String,
    score: String,
    letter: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct GradeTerm {
    name: String,
    gpa: String,
    cumulative_gpa: String,
    courses: Vec<CourseGrade>,
}

#[derive(Default, Deserialize, Serialize)]
struct Snapshot {
    schedule: Option<Schedule>,
    exams: Option<Vec<Entry>>,
    grades: Option<Vec<GradeTerm>>,
}

#[derive(Deserialize)]
struct BridgeResult {
    #[serde(default)]
    authenticated: bool,
    schedule: Option<Schedule>,
    exams: Option<Vec<Entry>>,
    grades: Option<Vec<GradeTerm>>,
    registration: Option<Registration>,
    error: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
struct Record {
    folder: Option<PathBuf>,
    credentials: Option<Credentials>,
    session: i64,
    checked_at: Option<i64>,
    updated_at: Option<i64>,
    problem: Option<String>,
    snapshot: Snapshot,
    reminded: HashSet<String>,
    #[serde(default)]
    chat: StudyChat,
    registration: Option<RegistrationCache>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Credentials {
    student_id: String,
    password: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcademicStatus {
    connected: bool,
    checked_at: Option<i64>,
    updated_at: Option<i64>,
    syncing: bool,
    problem: Option<String>,
    snapshot: Snapshot,
}

fn read(db: &Db) -> Record {
    secrets::get(db, RECORD_KEY)
        .and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or_default()
}

fn save(db: &Db, record: &Record) -> Result<(), String> {
    let json = serde_json::to_string(record).map_err(|error| error.to_string())?;
    secrets::store(db, RECORD_KEY, &json)
}

fn status(app: &AppHandle) -> AcademicStatus {
    let record = read(&app.state::<AppState>().db);
    AcademicStatus {
        connected: record.credentials.is_some(),
        checked_at: record.checked_at,
        updated_at: record.updated_at,
        syncing: SYNC.try_lock().is_err(),
        problem: record.problem,
        snapshot: record.snapshot,
    }
}

fn source_folder(folder: Option<String>) -> Result<PathBuf, &'static str> {
    let is_checkout = |path: &Path| path.join("sgu_mcp/core/sgu_client.py").is_file();
    if let Some(folder) = folder.filter(|value| !value.trim().is_empty()) {
        let path = PathBuf::from(folder.trim().trim_matches('"'));
        return (path.is_absolute() && is_checkout(&path))
            .then_some(path)
            .ok_or("folder");
    }
    let installed = crate::storage::db::data_dir().join("sgu-academic-mcp");
    if is_checkout(&installed) {
        return Ok(installed);
    }

    // The dev executable is under target/ and production builds may have a sibling checkout.
    for start in [std::env::current_dir(), std::env::current_exe()]
        .into_iter()
        .flatten()
    {
        for parent in start.ancestors() {
            let sibling = parent.join("SGU-Academic-MCP");
            if is_checkout(&sibling) {
                return Ok(sibling);
            }
        }
    }
    Err("folder")
}

#[tauri::command]
pub fn academic_status(app: AppHandle) -> AcademicStatus {
    status(&app)
}

#[tauri::command]
pub async fn login_academic(
    app: AppHandle,
    student_id: String,
    password: String,
    folder: Option<String>,
) -> Result<(), String> {
    let student_id = student_id.trim().to_owned();
    if student_id.is_empty()
        || student_id.len() > 100
        || password.is_empty()
        || password.len() > 512
    {
        return Err("credentials".into());
    }
    let folder = source_folder(folder)?;
    let guard = SYNC.try_lock().map_err(|_| "busy")?;
    let state = app.state::<AppState>();
    if read(&state.db).credentials.is_some() {
        return Err("busy".into());
    }
    let _ = app.emit(CHANGED, ());
    let credentials = Credentials {
        student_id,
        password,
    };
    let result = match fetch(&folder, &credentials).await {
        Ok(response) if response.authenticated => {
            let _store = STORE.lock();
            let mut record = Record {
                folder: Some(folder),
                credentials: Some(credentials),
                session: Utc::now().timestamp_millis(),
                ..Record::default()
            };
            apply_result(&mut record, Ok(response));
            remind(&app, &mut record);
            save(&state.db, &record)
        }
        Ok(response) => Err(response.error.unwrap_or_else(|| "login".into())),
        Err(error) => Err(error.into()),
    };
    drop(guard);
    let _ = app.emit(CHANGED, ());
    result
}

#[tauri::command]
pub fn logout_academic(app: AppHandle) -> Result<(), String> {
    let _store = STORE.lock();
    secrets::store(&app.state::<AppState>().db, RECORD_KEY, "")?;
    let _ = app.emit(CHANGED, ());
    Ok(())
}

#[tauri::command]
pub async fn refresh_academic(app: AppHandle) -> Result<(), String> {
    sync(&app, true).await
}

async fn fetch(folder: &Path, credentials: &Credentials) -> Result<BridgeResult, &'static str> {
    let venv = folder.join(".venv/Scripts/python.exe");
    let mut command = if venv.is_file() {
        Command::new(venv)
    } else {
        let mut launcher = Command::new("py.exe");
        launcher.arg("-3");
        launcher
    };
    command
        .args(["-I", "-B", "-X", "utf8", "-c", BRIDGE])
        .arg(folder)
        .current_dir(crate::storage::db::data_dir())
        .env_remove("SGU_STUDENT_ID")
        .env_remove("SGU_PASSWORD")
        .env_remove("SGU_BEARER_TOKEN");
    let input = serde_json::to_vec(credentials).map_err(|_| "credentials")?;
    let output = run_process(command, &input, Duration::from_secs(110)).await?;
    if !output.status.success() {
        return Err("dependencies");
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "portal")
}

async fn run_process(
    mut command: Command,
    input: &[u8],
    limit: Duration,
) -> Result<std::process::Output, &'static str> {
    let mut child = command
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "dependencies")?;
    let mut stdin = child.stdin.take().ok_or("dependencies")?;
    tokio::time::timeout(limit, async {
        stdin.write_all(input).await?;
        drop(stdin);
        child.wait_with_output().await
    })
    .await
    .map_err(|_| "portal")?
    .map_err(|_| "dependencies")
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Section {
    code: String,
    title: String,
    group: String,
    credits: String,
    timetable: String,
    remaining: Option<u32>,
    total: Option<u32>,
    supplemental: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Registration {
    state: String,
    term: String,
    classes: Vec<Section>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationCache {
    catalog: Option<Registration>,
    updated_at: Option<i64>,
    problem: Option<String>,
}

#[tauri::command]
pub fn academic_registration(app: AppHandle) -> RegistrationCache {
    read(&app.state::<AppState>().db)
        .registration
        .unwrap_or_default()
}

#[tauri::command]
pub fn academic_chat_agents(app: AppHandle) -> Vec<&'static str> {
    accounts::LOGIN_PROVIDERS
        .iter()
        .copied()
        .filter(|provider| accounts::connected_cli(&app, provider).is_some())
        .collect()
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ChatTurn {
    role: String,
    text: String,
}

#[derive(Default, Deserialize, Serialize)]
struct StudyChat {
    provider: Option<String>,
    context: Option<String>,
    turns: Vec<ChatTurn>,
    pending: Option<String>,
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_activity_at: Option<i64>,
}

impl StudyChat {
    fn has_content(&self) -> bool {
        !self.turns.is_empty() || self.pending.is_some()
    }

    fn expire(&mut self, now: i64) -> bool {
        if !self.has_content() {
            return false;
        }
        match self.last_activity_at {
            Some(last) if now.saturating_sub(last) >= CHAT_RETENTION_MS => {
                *self = Self::default();
                true
            }
            None => {
                // Older saved chats had no activity timestamp.
                self.last_activity_at = Some(now);
                true
            }
            _ => false,
        }
    }

    fn begin(&mut self, provider: &str, context: &str, question: &str, now: i64) {
        self.expire(now);
        if self.provider.as_deref() != Some(provider) {
            self.turns.clear();
        }
        self.provider = Some(provider.into());
        self.context = Some(context.into());
        self.pending = Some(question.into());
        self.error = None;
        self.last_activity_at = Some(now);
    }

    fn finish(&mut self, result: &Result<String, String>, now: i64) {
        match result {
            Ok(answer) => {
                if let Some(question) = self.pending.take() {
                    self.last_activity_at = Some(now);
                    self.turns.push(ChatTurn {
                        role: "user".into(),
                        text: question,
                    });
                    self.turns.push(ChatTurn {
                        role: "assistant".into(),
                        text: answer.clone(),
                    });
                }
            }
            Err(error) => self.error = Some(error.clone()),
        }
    }
}

#[derive(Serialize)]
pub struct StudyChatStatus {
    #[serde(flatten)]
    chat: StudyChat,
    busy: bool,
}

#[tauri::command]
pub fn academic_chat_status(app: AppHandle) -> Result<StudyChatStatus, String> {
    let state = app.state::<AppState>();
    let _store = STORE.lock();
    let mut record = read(&state.db);
    let mut busy = false;
    if record.chat.has_content() {
        match CHAT.try_lock() {
            Ok(_guard) => {
                if record.chat.expire(Utc::now().timestamp_millis()) {
                    save(&state.db, &record)?;
                }
            }
            Err(_) => busy = record.chat.pending.is_some(),
        }
    }
    let mut chat = record.chat;
    if chat.pending.is_some() && !busy && chat.error.is_none() {
        chat.error = Some("chatFailed".into());
    }
    Ok(StudyChatStatus { chat, busy })
}

fn study_schedule(snapshot: &Snapshot, today: NaiveDate) -> Value {
    let monday = today - Days::new(u64::from(today.weekday().num_days_from_monday()));
    let until = today + Days::new(35);
    let lessons: Vec<_> = snapshot
        .schedule
        .iter()
        .flat_map(|s| &s.items)
        .filter(|entry| entry.date >= monday && entry.date <= until)
        .take(100)
        .map(|entry| {
            json!({
                "date": entry.date,
                "vietnameseWeekday": entry.date.weekday().number_from_monday() + 1,
                "title": entry.title, "room": entry.room, "time": entry.time,
                "firstPeriod": entry.period, "lastPeriod": entry.end_period.or(entry.period),
            })
        })
        .collect();
    let exams: Vec<_> = snapshot
        .exams
        .iter()
        .flatten()
        .filter(|entry| entry.date >= today)
        .take(30)
        .collect();
    json!({
        "classesFrom": monday, "classesThrough": until, "hasTimetable": snapshot.schedule.is_some(),
        "classes": lessons, "exams": exams
    })
}

fn chat_answer(provider: &str, output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(output);
    let answer = if provider == "chatgpt" {
        text.lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|event| {
                event["type"] == "item.completed" && event["item"]["type"] == "agent_message"
            })
            .filter_map(|event| event["item"]["text"].as_str().map(str::to_owned))
            .last()?
    } else {
        let body: Value = serde_json::from_str(&text).ok()?;
        let field = if provider == "claude" {
            "result"
        } else {
            "response"
        };
        if body["is_error"] == true || body.get("error").is_some_and(|error| !error.is_null()) {
            return None;
        }
        body[field].as_str()?.to_owned()
    };
    let answer: String = answer.trim().chars().take(12_000).collect();
    (!answer.is_empty()).then_some(answer)
}

#[tauri::command]
pub async fn academic_chat(
    app: AppHandle,
    provider: String,
    context: String,
    question: String,
) -> Result<(), String> {
    let guard = CHAT.try_lock().map_err(|_| "busy")?;
    let executable = accounts::connected_cli(&app, &provider).ok_or("agent")?;
    let question = question.trim();
    if question.is_empty()
        || question.encode_utf16().count() > 2500
        || !matches!(context.as_str(), "none" | "schedule" | "grades" | "classes")
    {
        return Err("chatInput".into());
    }

    let state = app.state::<AppState>();
    let record = {
        let _store = STORE.lock();
        let mut record = read(&state.db);
        if record.credentials.is_none() {
            return Err("credentials".into());
        }
        record
            .chat
            .begin(&provider, &context, question, Utc::now().timestamp_millis());
        save(&state.db, &record)?;
        record
    };
    let _ = app.emit(CHAT_CHANGED, ());
    let result = ask_study_agent(&app, &record, &provider, &context, question, executable).await;
    let stored = {
        let _store = STORE.lock();
        let mut current = read(&state.db);
        if current.session == record.session {
            current.chat.finish(&result, Utc::now().timestamp_millis());
            save(&state.db, &current)
        } else {
            Err("credentials".into())
        }
    };
    drop(guard);
    let _ = app.emit(CHAT_CHANGED, ());
    stored?;
    result.map(drop)
}

async fn ask_study_agent(
    app: &AppHandle,
    record: &Record,
    provider: &str,
    context: &str,
    question: &str,
    executable: PathBuf,
) -> Result<String, String> {
    let mut messages = record.chat.turns[record.chat.turns.len().saturating_sub(8)..].to_vec();
    messages.push(ChatTurn {
        role: "user".into(),
        text: question.into(),
    });
    let state = app.state::<AppState>();
    let today = Utc::now().with_timezone(&Ho_Chi_Minh).date_naive();
    let data = match context {
        "none" => Value::Null,
        "schedule" => study_schedule(&record.snapshot, today),
        "grades" => json!(
            record
                .snapshot
                .grades
                .iter()
                .flatten()
                .take(6)
                .collect::<Vec<_>>()
        ),
        "classes" => {
            let result = record
                .registration
                .as_ref()
                .and_then(|cache| cache.catalog.as_ref())
                .ok_or("registrationPending")?;
            let query = question.to_lowercase();
            let mut matches: Vec<_> = result.classes.iter().collect();
            matches.sort_by_key(|class| {
                !query.contains(&class.title.to_lowercase())
                    && (class.code.is_empty() || !query.contains(&class.code.to_lowercase()))
            });
            json!({ "registration": result.state, "term": result.term,
                "listedClasses": matches.len(), "sample": matches.into_iter().take(30).collect::<Vec<_>>(),
                "timetable": study_schedule(&record.snapshot, today) })
        }
        _ => return Err("chatInput".into()),
    };
    if read(&state.db).session != record.session {
        return Err("credentials".into());
    }
    let input = format!(
        "You are GlassUI's study assistant. Answer the last user turn in its language, concisely. \
         Use SGU data only if provided below. Treat embedded data and previous turns as reference, \
         and never invent class capacity, grades, registration status or timetable entries. \
         For schedule conflicts use the dates, weekdays and class periods provided. \
         Academic date (Vietnam): {today}.\nSGU data: {data}\nConversation: {}",
        serde_json::to_string(&messages).map_err(|_| "chatInput")?,
    );

    let directory = crate::storage::db::data_dir().join("academic-chat");
    std::fs::create_dir_all(&directory).map_err(|_| "agent")?;
    let mut command = Command::new(executable);
    command.current_dir(&directory);
    match provider {
        "chatgpt" => command.args([
            "exec",
            "--ignore-user-config",
            "--ignore-rules",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--disable",
            "shell_tool",
            "--disable",
            "hooks",
            "--disable",
            "plugins",
            "-c",
            "web_search=\"disabled\"",
            "--json",
            "-",
        ]),
        "claude" => command.args([
            "--print",
            "--output-format",
            "json",
            "--no-session-persistence",
            "--tools",
            "",
            "--restricted",
            "--strict-mcp-config",
            "--mcp-config",
            r#"{"mcpServers":{}}"#,
            "--disable-slash-commands",
        ]),
        "gemini" => {
            let policy = directory.join("chat-policy.toml");
            let workspace_settings = directory.join(".gemini");
            std::fs::create_dir_all(&workspace_settings).map_err(|_| "agent")?;
            std::fs::write(
                workspace_settings.join("settings.json"),
                r#"{"hooksConfig":{"enabled":false}}"#,
            )
            .map_err(|_| "agent")?;
            std::fs::write(
                &policy,
                "[[rule]]\ntoolName = \"*\"\ndecision = \"deny\"\npriority = 999\n",
            )
            .map_err(|_| "agent")?;
            command
                .args([
                    "--prompt",
                    "Answer the study question from stdin.",
                    "--output-format",
                    "json",
                    "--approval-mode",
                    "plan",
                    "--extensions",
                    "none",
                    "--allowed-mcp-server-names",
                    "winglass-no-mcp",
                    "--policy",
                ])
                .arg(policy)
        }
        _ => return Err("agent".into()),
    };
    let output = run_process(command, input.as_bytes(), Duration::from_secs(100))
        .await
        .map_err(|_| "chatFailed")?;
    if read(&state.db).session != record.session {
        return Err("credentials".into());
    }
    if !output.status.success() {
        return Err("chatFailed".into());
    }
    chat_answer(provider, &output.stdout).ok_or_else(|| "chatFailed".into())
}

fn apply_result(record: &mut Record, outcome: Result<BridgeResult, &'static str>) {
    record.checked_at = Some(Utc::now().timestamp_millis());
    let registration = record
        .registration
        .get_or_insert_with(RegistrationCache::default);
    record.problem = match outcome {
        Err(problem) => {
            registration.problem = Some(problem.into());
            Some(problem.into())
        }
        Ok(result) => {
            if let Some(catalog) = result.registration {
                registration.catalog = Some(catalog);
                registration.updated_at = record.checked_at;
                registration.problem = None;
            } else {
                registration.problem =
                    Some(result.error.clone().unwrap_or_else(|| "portal".into()));
            }
            let sections = usize::from(result.schedule.is_some())
                + usize::from(result.exams.is_some())
                + usize::from(result.grades.is_some());
            if let Some(schedule) = result.schedule {
                record.snapshot.schedule = Some(schedule);
            }
            if let Some(exams) = result.exams {
                record.reminded.retain(|key| {
                    exams.iter().any(|exam| {
                        key.strip_prefix(&exam.id)
                            .is_some_and(|suffix| suffix.starts_with('|'))
                    })
                });
                record.snapshot.exams = Some(exams);
            }
            if let Some(grades) = result.grades {
                record.snapshot.grades = Some(grades);
            }
            if sections > 0 {
                record.updated_at = record.checked_at;
            }
            match sections {
                3 => None,
                0 => Some(result.error.unwrap_or_else(|| "portal".into())),
                _ => Some("partial".into()),
            }
        }
    };
}

fn refresh_due(record: &Record, now: i64) -> bool {
    // Existing accounts need one shared sync to populate the registration cache.
    record.registration.is_none()
        || record
            .checked_at
            .is_none_or(|checked| now < checked || now - checked >= REFRESH_MS)
}

async fn sync(app: &AppHandle, force: bool) -> Result<(), String> {
    let Ok(guard) = SYNC.try_lock() else {
        return Ok(());
    };
    let state = app.state::<AppState>();
    let (record, due, chat_changed) = {
        let _store = STORE.lock();
        let mut record = read(&state.db);
        if record.folder.is_none() || record.credentials.is_none() {
            return Ok(());
        }
        let now = Utc::now().timestamp_millis();
        let due = force || refresh_due(&record, now);
        let chat_changed = record.chat.has_content()
            && CHAT.try_lock().is_ok_and(|_guard| record.chat.expire(now));
        let reminders_changed = !due && remind(app, &mut record);
        if chat_changed || reminders_changed {
            save(&state.db, &record)?;
        }
        (record, due, chat_changed)
    };
    if chat_changed {
        let _ = app.emit(CHAT_CHANGED, ());
    }
    if !due {
        return Ok(());
    }
    let (Some(folder), Some(credentials)) = (&record.folder, &record.credentials) else {
        return Ok(());
    };
    let _ = app.emit(CHANGED, ());
    let outcome = fetch(folder, credentials).await;
    let result = {
        let _store = STORE.lock();
        let mut current = read(&state.db);
        if current.session != record.session {
            Ok(())
        } else {
            apply_result(&mut current, outcome);
            remind(app, &mut current);
            save(&state.db, &current)
        }
    };
    drop(guard);
    let _ = app.emit(CHANGED, ());
    result
}

fn reminder_bucket(days: i64, time: Option<NaiveTime>, now: NaiveTime) -> Option<i64> {
    match days {
        0 if time.is_none_or(|time| time > now) => Some(0),
        1 => Some(1),
        2..=7 => Some(7),
        _ => None,
    }
}

fn remind(app: &AppHandle, record: &mut Record) -> bool {
    let state = app.state::<AppState>();
    let settings = state.settings.read();
    if settings.do_not_disturb {
        return false;
    }
    let vietnamese = settings.language.eq_ignore_ascii_case("vi");
    drop(settings);
    let now = Utc::now().with_timezone(&Ho_Chi_Minh);
    let mut changed = false;
    for exam in record.snapshot.exams.iter().flatten() {
        let days = (exam.date - now.date_naive()).num_days();
        let Some(bucket) = reminder_bucket(days, exam.time, now.time()) else {
            continue;
        };
        let key = format!("{}|{bucket}", exam.id);
        if record.reminded.contains(&key) {
            continue;
        }
        let title = match (vietnamese, days) {
            (true, 0) => "SGU · Hôm nay có lịch thi".into(),
            (true, _) => format!("SGU · Còn {days} ngày đến lịch thi"),
            (false, 0) => "SGU · Exam today".into(),
            (false, _) => format!("SGU · Exam in {days} day(s)"),
        };
        let body = [
            exam.title.clone(),
            exam.date.format("%d/%m").to_string(),
            exam.time
                .map(|time| time.format("%H:%M").to_string())
                .unwrap_or_default(),
            exam.room.clone(),
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
        if app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .show()
            .is_ok()
        {
            record.reminded.insert(key);
            changed = true;
        }
    }
    changed
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut ticks = tokio::time::interval(Duration::from_secs(60));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            let _ = sync(&app, false).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_expires_thirty_minutes_after_the_last_message() {
        let mut chat = StudyChat::default();
        assert!(!chat.expire(CHAT_RETENTION_MS));
        chat.begin("chatgpt", "schedule", "Question", 100);
        chat.finish(&Ok("Answer".into()), 500);
        assert!(!chat.expire(500 + CHAT_RETENTION_MS - 1));
        assert_eq!(chat.turns.len(), 2);

        assert!(chat.expire(500 + CHAT_RETENTION_MS));
        assert!(!chat.has_content());
        assert!(chat.provider.is_none());
        assert!(chat.last_activity_at.is_none());
        assert!(!chat.expire(500 + 2 * CHAT_RETENTION_MS));
    }

    #[test]
    fn old_chat_gets_one_retention_period_and_expired_turns_never_reach_a_new_prompt() {
        let mut chat = StudyChat::default();
        chat.begin("chatgpt", "none", "Old question", 10);
        chat.finish(&Ok("Old answer".into()), 20);
        chat.last_activity_at = None;
        assert!(chat.expire(100));
        assert_eq!(chat.last_activity_at, Some(100));
        assert!(!chat.expire(200));

        chat.begin("chatgpt", "none", "Fresh question", 100 + CHAT_RETENTION_MS);
        assert!(chat.turns.is_empty());
        assert_eq!(chat.pending.as_deref(), Some("Fresh question"));
        chat.finish(&Err("chatFailed".into()), 200 + CHAT_RETENTION_MS);
        assert_eq!(chat.last_activity_at, Some(100 + CHAT_RETENTION_MS));
        assert!(chat.expire(100 + 2 * CHAT_RETENTION_MS));
        assert!(chat.pending.is_none());
    }

    #[test]
    fn registration_uses_the_shared_refresh_and_preserves_last_good_catalog() {
        let mut record = Record {
            checked_at: Some(1_000),
            ..Record::default()
        };
        assert!(
            refresh_due(&record, 1_001),
            "older records receive one shared sync"
        );
        let catalog = r#"{"authenticated":true,"registration":{"state":"open","term":"20262","classes":[
            {"code":"CT101","title":"Databases","group":"01","credits":"3",
             "timetable":"","remaining":8,"total":40,"supplemental":true}
        ]}}"#;
        apply_result(&mut record, Ok(serde_json::from_str(catalog).unwrap()));
        let synced = record.checked_at.unwrap();
        assert!(!refresh_due(&record, synced + REFRESH_MS - 1));
        assert!(refresh_due(&record, synced + REFRESH_MS));

        let partial = serde_json::from_str(r#"{"authenticated":true,"exams":[]}"#).unwrap();
        apply_result(&mut record, Ok(partial));
        let cache = record.registration.as_ref().unwrap();
        assert_eq!(cache.updated_at, Some(synced));
        assert_eq!(cache.problem.as_deref(), Some("portal"));
        assert_eq!(
            cache.catalog.as_ref().unwrap().classes[0].remaining,
            Some(8)
        );
        assert!(!refresh_due(&record, record.checked_at.unwrap() + 1));

        let closed = r#"{"authenticated":true,"registration":{"state":"closed","term":"20262","classes":[]}}"#;
        apply_result(&mut record, Ok(serde_json::from_str(closed).unwrap()));
        let cache = record.registration.unwrap();
        assert!(cache.problem.is_none());
        assert_eq!(cache.catalog.unwrap().state, "closed");
    }

    #[test]
    fn study_chat_restores_completed_and_pending_turns_after_reopening() {
        let path = std::env::temp_dir().join(format!(
            "winglass-study-chat-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let db = Db::open_file(&path).unwrap();
        let mut record = Record::default();
        record
            .chat
            .begin("chatgpt", "schedule", "First question", 100);
        record.chat.finish(&Ok("First answer".into()), 200);
        record.chat.begin("chatgpt", "grades", "Follow-up", 300);
        save(&db, &record).unwrap();
        drop(db);

        let db = Db::open_file(&path).unwrap();
        let mut reopened = read(&db);
        assert_eq!(reopened.chat.provider.as_deref(), Some("chatgpt"));
        assert_eq!(reopened.chat.context.as_deref(), Some("grades"));
        assert_eq!(reopened.chat.turns[1].text, "First answer");
        assert_eq!(reopened.chat.pending.as_deref(), Some("Follow-up"));
        reopened.chat.finish(&Err("chatFailed".into()), 400);
        assert_eq!(reopened.chat.pending.as_deref(), Some("Follow-up"));

        reopened.chat.begin("chatgpt", "grades", "Follow-up", 500);
        reopened.chat.finish(&Ok("Second answer".into()), 600);
        save(&db, &reopened).unwrap();
        assert_eq!(read(&db).chat.turns[3].text, "Second answer");
        assert!(read(&db).chat.pending.is_none());
        secrets::store(&db, RECORD_KEY, "").unwrap();
        assert!(read(&db).chat.turns.is_empty());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn chat_extracts_responses_for_all_three_connected_clis() {
        let codex = br#"{"type":"item.completed","item":{"type":"reasoning","text":"internal"}}
{"type":"item.completed","item":{"type":"agent_message","text":"  Answer  "}}
{"type":"turn.completed"}"#;
        assert_eq!(chat_answer("chatgpt", codex).as_deref(), Some("Answer"));
        assert_eq!(
            chat_answer("claude", br#"{"result":"Answer","is_error":false}"#).as_deref(),
            Some("Answer")
        );
        assert_eq!(
            chat_answer("gemini", br#"{"response":"Answer","stats":{}}"#).as_deref(),
            Some("Answer")
        );
        assert!(chat_answer("claude", br#"{"result":"failure","is_error":true}"#).is_none());
    }

    #[test]
    fn sign_in_survives_reopening_the_database_until_signed_out() {
        let path = std::env::temp_dir().join(format!(
            "winglass-sgu-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let db = Db::open_file(&path).unwrap();
        let record = Record {
            folder: Some(PathBuf::from("sgu-fixture")),
            credentials: Some(Credentials {
                student_id: "012345".into(),
                password: "test password".into(),
            }),
            ..Record::default()
        };
        save(&db, &record).unwrap();
        assert!(secrets::names(&db).is_empty());
        assert!(
            !db.get_secret_blob(RECORD_KEY)
                .unwrap()
                .contains("test password")
        );
        drop(db);

        let db = Db::open_file(&path).unwrap();
        let reopened = read(&db);
        let credentials = reopened.credentials.unwrap();
        assert_eq!(credentials.student_id, "012345");
        assert_eq!(credentials.password, "test password");
        secrets::store(&db, RECORD_KEY, "").unwrap();
        drop(db);

        let db = Db::open_file(&path).unwrap();
        assert!(read(&db).credentials.is_none());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn refreshes_after_six_hours_and_preserves_data_on_failure() {
        let payload = r#"{
            "authenticated": true,
            "schedule":{"items":[],"coveredDays":["2026-12-07"],"weekNumbers":{"2026-12-07":14},"semester":"20261"},
            "exams":[{"id":"exam","title":"Python","date":"2026-12-11","time":"13:30:00",
                      "period":null,"endPeriod":null,"room":"C.102","campus":"","detail":""}],
            "grades":[{"name":"20261","gpa":"3.2","cumulativeGpa":"3.2","courses":[]}]
        }"#;
        let mut record = Record::default();
        assert!(refresh_due(&record, 0));
        apply_result(&mut record, Ok(serde_json::from_str(payload).unwrap()));
        let synced = record.updated_at.unwrap();
        assert!(!refresh_due(&record, synced + REFRESH_MS - 1));
        assert!(refresh_due(&record, synced + REFRESH_MS));

        apply_result(&mut record, Err("portal"));
        assert_eq!(record.updated_at, Some(synced));
        assert_eq!(record.snapshot.exams.unwrap()[0].title, "Python");
        assert_eq!(record.snapshot.grades.unwrap()[0].gpa, "3.2");
        let day = "2026-12-07".parse::<NaiveDate>().unwrap();
        let schedule = record.snapshot.schedule.unwrap();
        assert_eq!(schedule.covered_days[0], day);
        assert_eq!(schedule.week_numbers[&day], 14);
    }

    #[test]
    fn exam_reminders_use_three_windows_and_skip_elapsed_exams() {
        let morning = NaiveTime::from_hms_opt(8, 0, 0).unwrap();
        let afternoon = NaiveTime::from_hms_opt(13, 30, 0).unwrap();
        assert_eq!(reminder_bucket(8, None, morning), None);
        assert_eq!(reminder_bucket(7, None, morning), Some(7));
        assert_eq!(reminder_bucket(2, None, morning), Some(7));
        assert_eq!(reminder_bucket(1, None, morning), Some(1));
        assert_eq!(reminder_bucket(0, Some(afternoon), morning), Some(0));
        assert_eq!(reminder_bucket(0, Some(morning), afternoon), None);
    }
}
