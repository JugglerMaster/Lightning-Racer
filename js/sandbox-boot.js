(function () {
  const KEY = 'lr-editor-testdrive-course';
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch { raw = null; }
  if (!raw) return;
  let project = null;
  try { project = JSON.parse(raw); } catch { project = null; }
  if (!project) return;

  // Force bootGame() to load our in-memory course without touching main.js.
  let prevCourse = null;
  try { prevCourse = localStorage.getItem('dv_course'); localStorage.setItem('dv_course', '__testdrive__'); } catch {}
  const manifest = { courses: [{ id: '__testdrive__', file: '__testdrive__.ldtk', name: 'Test Drive', author: 'editor sandbox' }] };
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.includes('assets/courses/courses.json')) {
      // restore user's normal course selection after boot picks the testdrive entry
      try { if (prevCourse) localStorage.setItem('dv_course', prevCourse); else localStorage.removeItem('dv_course'); } catch {}
      return Promise.resolve(new Response(JSON.stringify(manifest), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url.includes('assets/courses/__testdrive__.ldtk')) {
      return Promise.resolve(new Response(JSON.stringify(project), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return origFetch(input, init);
  };

  // Auto-enter offline mode once the join form exists.
  window.addEventListener('load', () => {
    const btn = document.getElementById('offlineBtn');
    if (btn) btn.click();
    const status = document.getElementById('joinStatus');
    if (status) status.textContent = 'SANDBOX TEST DRIVE (LOCAL ONLY)';
  });
})();
