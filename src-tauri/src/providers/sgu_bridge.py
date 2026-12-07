"""Sync through SGU Academic MCP's Python client using credentials passed over stdin."""

import asyncio
import html
import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timedelta


def field(row, *keys):
    for key in keys:
        value = row.get(key)
        if isinstance(value, (str, int, float)) and not isinstance(value, bool):
            value = str(value).strip()
            if value:
                return html.unescape(re.sub(r"<[^>]*>", " ", value))
    return ""


def day(value):
    for pattern in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(re.split(r"[T ]", value)[0], pattern).date()
        except ValueError:
            continue
    return None


def clock(value):
    match = re.fullmatch(r"(\d{1,2}):(\d{2})(?::\d{2})?", value)
    if match and int(match[1]) < 24 and int(match[2]) < 60:
        return f"{int(match[1]):02d}:{match[2]}:00"
    return None


def number(value):
    return int(value) if value.isascii() and value.isdecimal() else 0


def payload(response):
    if not isinstance(response, dict) or response.get("success") is False or response.get("error"):
        raise ValueError("SGU request failed")
    if str(response.get("code", 200)) != "200":
        raise ValueError("SGU returned an error code")
    return response["data"]


def records(parent, key):
    result = parent[key]
    if not isinstance(result, list) or any(not isinstance(row, dict) for row in result):
        raise ValueError(f"Invalid SGU collection: {key}")
    return result


def item(row, when, period, end, room, campus, kind, time=None, detail=""):
    title = field(row, "ten_mon", "ten_mon_hoc", "ma_mon")
    if not title:
        raise ValueError("Missing course name")
    key = [kind, when.isoformat(), field(row, "ma_mon") or title, time, period,
           field(row, "ma_nhom", "nhom_thi", "to_thi"), room]
    return {
        "id": json.dumps(key, ensure_ascii=False, separators=(",", ":")),
        "title": title,
        "date": when.isoformat(),
        "time": time,
        "period": period or None,
        "endPeriod": end if end > period else None,
        "room": room,
        "campus": "" if campus == "Chưa xác định" else campus,
        "detail": detail,
    }


def ordered(items):
    return sorted({row["id"]: row for row in items}.values(),
                  key=lambda row: (row["date"], row["time"] or "24:00", row["period"] or 99, row["title"]))


def schedule(response, campus_for, label_for):
    data = payload(response)
    weeks = records(data, "ds_tuan_tkb")
    sessions = []
    covered = set()
    week_numbers = {}
    for week in weeks:
        start = day(field(week, "ngay_bat_dau"))
        end = day(field(week, "ngay_ket_thuc"))
        week_number = number(field(week, "tuan_hoc_ky"))
        if start and week_number:
            monday = start - timedelta(days=start.weekday())
            week_numbers[monday.isoformat()] = week_number
        if start and end and 0 <= (end - start).days <= 6:
            covered.update((start + timedelta(days=n)).isoformat() for n in range((end - start).days + 1))
        for row in records(week, "ds_thoi_khoa_bieu"):
            when = day(field(row, "ngay_hoc"))
            weekday = number(field(row, "thu_kieu_so"))
            if not when and start and end and 2 <= weekday <= 8:
                candidate = start + timedelta(days=(weekday - 2 - start.weekday()) % 7)
                if candidate <= end:
                    when = candidate
            if not when:
                raise ValueError("Missing class date")
            covered.add(when.isoformat())
            period = number(field(row, "tiet_bat_dau"))
            end_period = period + max(1, number(field(row, "so_tiet"))) - 1
            room = field(row, "ma_phong", "ten_phong", "phong")
            sessions.append(item(row, when, period, end_period, room, campus_for(room), "class",
                                 clock(field(row, "gio_bat_dau")), field(row, "ten_giang_vien")))
    info = data.get("loai_thoi_gian") or {}
    semester = response.get("hoc_ky") or info.get("NHHK")
    return {"items": ordered(sessions), "coveredDays": sorted(covered), "weekNumbers": week_numbers,
            "semester": label_for(semester, info).get("hoc_ky_hien_thi") or str(semester or "")}


def exams(responses, campus_for):
    result = []
    for response in responses:
        rows = payload(response)
        if isinstance(rows, dict):
            # SGU can return an empty data object before posting a schedule.
            rows = records(rows, "ds_lich_thi") if rows else []
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError("Invalid exam list")
        for row in rows:
            when = day(field(row, "ngay_thi", "ngay"))
            if not when:
                raise ValueError("Missing exam date")
            period = number(field(row, "tiet_bat_dau"))
            room = field(row, "ma_phong", "phong_thi", "ten_phong")
            detail = " · ".join(filter(None, (
                field(row, "hinh_thuc_thi"), field(row, "dia_diem_thi"),
                field(row, "so_phut") + " phút" if field(row, "so_phut") else "",
            )))
            result.append(item(row, when, period, 0, room, campus_for(room), "exam",
                               clock(field(row, "gio_bat_dau", "gio_thi")), detail))
    return ordered(result)


def grades(response, label_for):
    result = []
    for term in records(payload(response), "ds_diem_hocky"):
        code = field(term, "hoc_ky", "ma_hoc_ky", "id_hoc_ky")
        name = label_for(code, term).get("hoc_ky_hien_thi") or field(term, "ten_hoc_ky") or code
        courses = [{
            "title": field(row, "ten_mon", "ma_mon"),
            "code": field(row, "ma_mon"),
            "credits": field(row, "so_tin_chi"),
            "score": field(row, "diem_tk"),
            "letter": field(row, "diem_tk_chu"),
        } for row in records(term, "ds_diem_mon_hoc")]
        result.append((code, {"name": name, "gpa": field(term, "dtb_hk_he4"),
                              "cumulativeGpa": field(term, "dtb_tich_luy_he_4"), "courses": courses}))
    return [term for _, term in sorted(result, key=lambda pair: pair[0], reverse=True)]


def seats(row, key):
    value = field(row, key)
    return int(value) if value.isascii() and value.isdecimal() and len(value) <= 9 else None


def registration(response):
    if not isinstance(response, dict):
        raise ValueError("Invalid SGU registration response")
    try:
        data = payload(response)
    except (KeyError, ValueError):
        note = " ".join(field(response, key) for key in ("message", "thong_bao", "details"))
        ascii_note = "".join(c for c in unicodedata.normalize("NFD", note.casefold())
                             if not unicodedata.combining(c)).replace("đ", "d")
        if re.search(r"(ngoai|khong trong|chua den|da het|het) thoi gian dang ky", ascii_note):
            return {"state": "closed", "term": "", "classes": []}
        raise
    if not isinstance(data, dict):
        raise ValueError("Invalid SGU registration data")
    active = data.get("trong_thoi_gian_dang_ky")
    state = "open" if active in (True, "true", "1") else "closed" if active in (False, "false", "0") else "unknown"
    names = {field(row, "ma"): field(row, "ten") for row in data.get("ds_mon_hoc") or []
             if isinstance(row, dict)}
    classes = []
    for row in records(data, "ds_nhom_to") if "ds_nhom_to" in data else []:
        code = field(row, "ma_mon")
        title = field(row, "ten_mon") or names.get(code) or code
        if not title:
            continue
        total = seats(row, "sl_cp")
        remaining = seats(row, "sl_cl")
        enrolled = seats(row, "sl_dk")
        if remaining is None and total is not None and enrolled is not None:
            remaining = max(0, total - enrolled)
        round_name = field(row, "ten_dot_dang_ky", "loai_dang_ky") or field(data, "ten_dot_dang_ky")
        supplemental = (row.get("is_bo_sung") in (True, 1, "1")
                        or "bổ sung" in round_name.casefold())
        timetable = row.get("tkb")
        timetable = re.sub(r"<(?:hr|br)\b[^>]*>", "\n", timetable, flags=re.IGNORECASE) if isinstance(timetable, str) else ""
        classes.append({
            "code": code, "title": title, "group": field(row, "nhom_to", "ma_nhom"),
            "credits": field(row, "so_tc_so", "so_tin_chi"), "timetable": field({"tkb": timetable}, "tkb"),
            "remaining": remaining, "total": total, "supplemental": supplemental,
        })
    return {"state": state, "term": field(data, "hoc_ky_dang_ky"), "classes": classes}


class SyncCache:
    """Share API results within one run without writing unencrypted records to disk."""

    def __init__(self):
        self.values = {}

    def get(self, key):
        return self.values.get(key)

    def set(self, key, value, ttl_seconds=None):
        self.values[key] = value


async def sync():
    sys.path.insert(0, sys.argv[1])
    os.environ.update(SGU_PORTAL_URL="https://thongtindaotao.sgu.edu.vn",
                      SGU_VERIFY_SSL="true", SGU_DB_PATH=":memory:")
    try:
        from sgu_mcp.core.sgu_client import sgu_client
        from sgu_mcp.modules.schedule import resolve_campus
    except ImportError:
        return {"error": "dependencies"}

    try:
        from sgu_mcp.semesters import semester_display_info
    except ModuleNotFoundError:
        def semester_display_info(code, details):
            name = field(details, "ten_hoc_ky")
            match = re.fullmatch(r"(20\d{2})([1-3])", str(code or ""))
            if match and not name:
                year, term = match.groups()
                name = f"Học kỳ {term} - Năm học {year}-{int(year) + 1}"
            return {"hoc_ky_hien_thi": name}

    credentials = json.load(sys.stdin)
    sgu_client.cache = SyncCache()
    try:
        login = await sgu_client.login(credentials["studentId"], credentials["password"])
    except Exception:
        return {"error": "portal"}
    if not login.get("success"):
        return {"error": "portal" if (login.get("status_code") or 0) >= 500 else "login"}

    async def collect(request):
        try:
            return await request
        except Exception:
            return None

    async def read_schedule():
        return schedule(await sgu_client.get_weekly_schedule(), resolve_campus, semester_display_info)

    async def read_exams():
        final = await sgu_client.get_exam_schedule()
        midterm = await sgu_client.get_exam_schedule(is_midterm=True)
        return exams([final, midterm], resolve_campus)

    async def read_grades():
        return grades(await sgu_client.get_grades(), semester_display_info)

    async def read_registration():
        # The portal requests the complete list available to the signed-in student.
        return registration(await sgu_client.get_course_catalog(limit=99999))

    # Resolve the active term before fetching the other academic sections. The upstream cache
    # then reuses the same term resolution for the exam calls.
    weekly = await collect(read_schedule())
    exam_list, grade_list, catalog = await asyncio.gather(
        collect(read_exams()), collect(read_grades()), collect(read_registration())
    )
    return {"authenticated": True, "schedule": weekly, "exams": exam_list, "grades": grade_list,
            "registration": catalog}


if __name__ == "__main__":
    print(json.dumps(asyncio.run(sync()), ensure_ascii=True, allow_nan=False))
