#!/usr/bin/env python3
"""Zero-dependency image gallery server for review folders.

Walks a directory tree, turns every image under it into a click-through
gallery: a thumbnail index on `/`, and one image per page on `/view/<path>`
with prev/next buttons (plus arrow keys) so you can page through a set.

Usage:
    python3 tools/imgview.py [ROOT] [--port 8765] [--host 127.0.0.1]

ROOT defaults to the working directory. Only image files under ROOT are
reachable; the server never exposes the rest of the tree. Ctrl-C stops it.
"""
import argparse
import html
import mimetypes
import os
import sys
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

IMAGE_EXT = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif'}

PAGE = """<!doctype html>
<html><head><meta charset="utf-8"><title>{title}</title>
<style>
 body {{ margin: 0; font: 14px/1.4 system-ui, sans-serif; background: #202020; color: #eee; }}
 a {{ color: #9cd0ff; }}
 h1 {{ font-size: 16px; margin: 12px 16px; }}
 h2 {{ font-size: 13px; margin: 18px 16px 6px; color: #aaa; font-weight: 600; }}
 .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
          gap: 10px; padding: 4px 16px 24px; }}
 .cell {{ background: #2c2c2c; border-radius: 6px; padding: 8px; text-align: center; }}
 .cell a {{ display: block; text-decoration: none; color: #ccc; font-size: 12px;
            word-break: break-all; margin-top: 6px; }}
 .cell img {{ max-width: 100%; max-height: 150px; object-fit: contain; background: #444;
              border-radius: 3px; }}
 .cell:hover {{ outline: 2px solid #9cd0ff; }}
</style></head>
<body>
<h1><a href="./">images</a> &mdash; {count} files under {root}</h1>
{sections}
</body></html>
"""

VIEW = """<!doctype html>
<html><head><meta charset="utf-8"><title>{name} &mdash; imgview</title>
<style>
 body {{ margin: 0; font: 14px/1.4 system-ui, sans-serif; background: #181818; color: #eee;
         display: flex; flex-direction: column; height: 100vh; }}
 header {{ display: flex; align-items: center; gap: 10px; padding: 8px 12px;
           background: #242424; }}
 header a {{ color: #9cd0ff; text-decoration: none; }}
 .name {{ flex: 1; text-align: center; color: #ccc; overflow: hidden;
          text-overflow: ellipsis; white-space: nowrap; }}
 button {{ font: inherit; padding: 4px 14px; background: #3a3a3a; color: #eee;
           border: 0; border-radius: 4px; cursor: pointer; }}
 button:hover {{ background: #505050; }}
 .stage {{ flex: 1; display: flex; align-items: center; justify-content: center;
           min-height: 0; padding: 10px; }}
 .stage img {{ max-width: 100%; max-height: 100%; object-fit: contain; }}
</style></head>
<body>
<header>
  <a href="{gallery}">&larr; gallery</a>
  <button onclick="go(-1)" title="previous (left arrow)">&lsaquo; prev</button>
  <span class="name">{name} &middot; {pos} / {total}</span>
  <button onclick="go(1)" title="next (right arrow)">next &rsaquo;</button>
</header>
<div class="stage"><img src="{src}" alt="{name}"></div>
<script>
const PREV = {prev}, NEXT = {next};
function go(d) {{ location.href = d < 0 ? PREV : NEXT; }}
addEventListener('keydown', e => {{
  if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'ArrowLeft') go(-1);
}});
</script>
</body></html>
"""


def collect_images(root):
    """Sorted [(relpath, dirname)] for every image file under root."""
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        rel_dir = os.path.relpath(dirpath, root)
        for fn in sorted(filenames):
            if os.path.splitext(fn)[1].lower() in IMAGE_EXT:
                rel = os.path.normpath(os.path.join(rel_dir, fn))
                out.append((rel.replace(os.sep, '/'), '' if rel_dir == '.' else rel_dir.replace(os.sep, '/')))
    out.sort()
    return out


class Handler(SimpleHTTPRequestHandler):
    root = '.'
    files = []

    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        if path in ('/', '/index.html'):
            self.gallery()
        elif path.startswith('/img/'):
            self.serve_image(path[len('/img/'):])
        elif path.startswith('/view/'):
            self.viewer(path[len('/view/'):])
        else:
            self.send_error(404, 'not found')

    def gallery(self):
        # rescan per request: the review flow keeps dropping new renders into
        # the tree while the server runs, and a startup-only snapshot would
        # hide them until a restart
        self.files = collect_images(self.root)
        sections = []
        last_dir = None
        for rel, d in self.files:
            if d != last_dir:
                if last_dir is not None:
                    sections.append('</div>')
                sections.append(f'<h2>{html.escape(d or ".")} ({sum(1 for _, dd in self.files if dd == d)})</h2><div class="grid">')
                last_dir = d
            href = '/view/' + urllib.parse.quote(rel)
            sections.append(
                f'<div class="cell"><a href="{href}"><img loading="lazy" '
                f'src="/img/{urllib.parse.quote(rel)}"></a>'
                f'<a href="{href}">{html.escape(rel)}</a></div>')
        if last_dir is not None:
            sections.append('</div>')
        body = PAGE.format(title='imgview', count=len(self.files),
                           root=html.escape(os.path.abspath(self.root)),
                           sections='\n'.join(sections))
        self.send_html(body)

    def viewer(self, rel):
        rel = rel.strip('/')
        self.files = collect_images(self.root)
        if rel not in [r for r, _ in self.files]:
            self.send_error(404, 'not found')
            return
        idx = [r for r, _ in self.files].index(rel)
        total = len(self.files)
        prev = urllib.parse.quote(self.files[(idx - 1) % total][0])
        nxt = urllib.parse.quote(self.files[(idx + 1) % total][0])
        body = VIEW.format(
            name=html.escape(rel), pos=idx + 1, total=total,
            gallery='/#%s' % urllib.parse.quote(os.path.dirname(rel)) if os.path.dirname(rel) else '/',
            src='/img/' + urllib.parse.quote(rel),
            prev=repr(prev), next=repr(nxt))
        self.send_html(body)

    def serve_image(self, rel):
        full = os.path.realpath(os.path.join(self.root, rel))
        root = os.path.realpath(self.root)
        if not full.startswith(root + os.sep) or not os.path.isfile(full):
            self.send_error(404, 'not found')
            return
        ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
        with open(full, 'rb') as fh:
            data = fh.read()
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        self.wfile.write(data)

    def send_html(self, body):
        data = body.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        if os.environ.get('IMGVIEW_QUIET'):
            return
        sys.stderr.write('%s %s\n' % (self.address_string(), fmt % args))


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('root', nargs='?', default='.', help='directory tree of images')
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--host', default='127.0.0.1')
    a = ap.parse_args()
    root = os.path.abspath(a.root)
    if not os.path.isdir(root):
        sys.exit(f'not a directory: {root}')
    Handler.root = root
    Handler.files = collect_images(root)
    if not Handler.files:
        sys.exit(f'no images under {root}')
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print(f'serving {len(Handler.files)} images from {root}')
    print(f'  http://{a.host}:{a.port}/   (gallery; arrow keys / prev-next in the viewer)')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
