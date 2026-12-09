import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
from urllib.parse import urlsplit


ASSET_DIRECTORY = Path(__file__).resolve().parent / "dist"
ASSETS = {
    "/": ("course.html", "text/html"),
    "/index.html": ("course.html", "text/html"),
    "/modules/resistors": ("resistors.html", "text/html"),
    "/modules/resistors/flashlight": ("index.html", "text/html"),
    "/fonarik": ("index.html", "text/html"),
    "/sandbox": ("sandbox.html", "text/html"),
    "/sandbox.css": ("sandbox.css", "text/css"),
    "/sandbox.js": ("sandbox.js", "text/javascript"),
    "/style.css": ("style.css", "text/css"),
    "/resistors.css": ("resistors.css", "text/css"),
    "/resistors.js": ("resistors.js", "text/javascript"),
    "/multimeter.css": ("multimeter.css", "text/css"),
    "/practice.css": ("practice.css", "text/css"),
    "/multimeter.js": ("multimeter.js", "text/javascript"),
    "/probe-leads.js": ("probe-leads.js", "text/javascript"),
    "/lab.js": ("lab.js", "text/javascript"),
    "/circuit.mjs": ("circuit.mjs", "text/javascript"),
}


class LabHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_asset(include_body=True)

    def do_HEAD(self):
        self.send_asset(include_body=False)

    def send_asset(self, *, include_body):
        asset = ASSETS.get(urlsplit(self.path).path.rstrip("/") or "/")
        if asset is None:
            self.send_error(404)
            return
        filename, content_type = asset
        with (ASSET_DIRECTORY / filename).open("rb") as file:
            content = file.read()
        self.send_response(200)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if include_body:
            self.wfile.write(content)


def local_addresses():
    try:
        records = socket.getaddrinfo(socket.gethostname(), None, family=socket.AF_INET)
    except OSError:
        return []
    return sorted({address[0] for *_, address in records if not address[0].startswith("127.")})


def main():
    parser = argparse.ArgumentParser(description="Запускает практикум по схемотехнике.")
    parser.add_argument("port", type=int, nargs="?", default=8080)
    parser.add_argument("--host", default="0.0.0.0")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Укажи номер порта от 1 до 65535.")
    try:
        server = ThreadingHTTPServer((args.host, args.port), LabHandler)
    except OSError as error:
        parser.exit(1, f"Сервер не запустился: {error}. Если порт занят, попробуй 8081.\n")
    with server:
        if args.host == "0.0.0.0":
            print(f"На этом ноутбуке     http://localhost:{args.port}", flush=True)
            for address in local_addresses():
                print(f"В локальной сети     http://{address}:{args.port}", flush=True)
            print("Если адресов несколько, выбери IPv4 адаптера Wi-Fi или Ethernet. Проверить можно командой ipconfig.", flush=True)
        else:
            print(f"Локальный адрес      http://{args.host}:{args.port}", flush=True)
        print("Ctrl+C останавливает сервер.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
