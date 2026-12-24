import "./browser-compat";
import { createRoot } from "react-dom/client";
import { initUiScale } from "./ui-scale";
import { lazy, Suspense } from "react";
import App, { startPageReady } from "./App";
import { readShellAnswers } from "./shell-answers";
import PageRecovery from "./PageRecovery";
import "./styles.css";
import "./design/tokens.css";
import "./design/components.css";
import "./design/shell.css";
import "./design/system.css";
const ScreenCheck = lazy(() => import("./ScreenCheck"));
const PhoneConnect = lazy(() => import("./PhoneConnect"));
const PhonePassword = lazy(() => import("./PhonePassword"));
const screenCheck = new URLSearchParams(location.search).get("screen-check") === "1";
const path = location.pathname.replace(/\/$/, "");
initUiScale();
const start = () => createRoot(document.getElementById("root")!).render(
  <PageRecovery>{screenCheck
    ? <Suspense fallback={<p role="status">Opening screen check…</p>}><ScreenCheck /></Suspense>
    : path === "/connect"
      ? <Suspense fallback={null}><PhoneConnect /></Suspense>
      : path === "/account/password"
        ? <Suspense fallback={null}><PhonePassword /></Suspense>
        : <App />}</PageRecovery>,
);
if (!window.tesplayEarly) start();
else void Promise.race([Promise.all([readShellAnswers(), startPageReady]), new Promise(resolve => setTimeout(resolve, 400))]).then(start);
