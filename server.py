from __future__ import annotations

import os

from forecasting_app import create_server


def main():
    db_path = os.environ.get("DATABASE_PATH", "data/dev.db")
    port = int(os.environ.get("PORT", "3000"))
    _app, server = create_server(db_path=db_path, port=port)
    print(f"Server listening on http://127.0.0.1:{port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
