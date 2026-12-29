// KWin 6: report only application IDs, never titles or typed input.
function report(window) {
    const app = window ? String(window.desktopFileName || window.resourceClass || "") : "";
    callDBus("org.semesterleague.LocalTracker", "/Activity", "org.semesterleague.LocalTracker", "Foreground", app);
}
workspace.windowActivated.connect(report);
report(workspace.activeWindow);
