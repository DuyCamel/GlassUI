import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "./index.css";

// The wallpaper never loads the dock's providers, widgets, or automation engine.
const Root = new URLSearchParams(window.location.search).get("window") === "wallpaper"
  ? lazy(() => import("./components/WallpaperWindow").then((m) => ({ default: m.WallpaperWindow })))
  : lazy(() => import("./App"));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Suspense fallback={null}><Root /></Suspense>
  </React.StrictMode>,
);
