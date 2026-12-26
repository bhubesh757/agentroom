"""CLI: python -m agentroom serve | init-db | demo --out events.json [--db sqlite:///...]"""
from __future__ import annotations

import argparse
import asyncio
import logging
import sys


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="agentroom", description="AgentRoom core")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("serve", help="run the API + agent runtime (HOST/PORT from env, default 127.0.0.1:8400)")
    sub.add_parser("init-db", help="create tables (and pgvector extension + HNSW index on Postgres)")
    d = sub.add_parser("demo", help="run the scripted zero-setup demo and write its events as JSON")
    d.add_argument("--out", default="events.json")
    d.add_argument("--db", default=None, help="database URL (default: a fresh temporary SQLite file)")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    if args.cmd == "demo":
        from .demo import ALL_EVENT_TYPES, run_demo

        logging.getLogger().setLevel(logging.WARNING)
        events = asyncio.run(run_demo(args.out, args.db))
        return 0 if ALL_EVENT_TYPES <= {e["type"] for e in events} else 1

    from .config import Settings

    settings = Settings.from_env()
    if args.cmd == "init-db":
        from .db import init_db, make_engine

        added = init_db(make_engine(settings.database_url))
        print("database initialised" + (f" (upgraded in place: added {', '.join(added)})" if added else ""))
        return 0

    import uvicorn

    from .api import create_app

    uvicorn.run(create_app(settings), host=settings.host, port=settings.port, log_level="info")
    return 0


if __name__ == "__main__":
    sys.exit(main())
