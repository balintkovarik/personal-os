// Apply the saved theme before first paint to avoid a flash. A file, not an inline script, so the CSP can stay strict.
try { var t = localStorage.getItem("pos.theme"); if (t === "light" || t === "dark") document.documentElement.dataset.theme = t; } catch (e) {}
