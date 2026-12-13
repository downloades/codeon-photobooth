from __future__ import annotations

import argparse
import getpass
import sys

from app.core.database import Base, SessionLocal, engine
from app.core.security import hash_password
from app.models import Admin
from app.services.bootstrap_service import ensure_bootstrap_data


def cmd_init_db(_args: argparse.Namespace) -> None:
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_bootstrap_data(db)
    print("데이터베이스 초기화 및 기본 데이터 시딩 완료.")


def cmd_create_admin(args: argparse.Namespace) -> None:
    Base.metadata.create_all(bind=engine)
    password = args.password or getpass.getpass("관리자 비밀번호 입력: ")
    if len(password) < 8:
        print("비밀번호는 최소 8자 이상이어야 합니다.", file=sys.stderr)
        sys.exit(1)

    with SessionLocal() as db:
        ensure_bootstrap_data(db)
        existing = db.query(Admin).filter(Admin.username == args.username).first()
        if existing:
            existing.password_hash = hash_password(password)
            existing.role = args.role
            existing.display_name = args.display_name or existing.display_name
            existing.is_active = True
            db.commit()
            print(f"기존 관리자 '{args.username}' ({args.role}) 정보를 업데이트했습니다.")
        else:
            db.add(
                Admin(
                    username=args.username,
                    display_name=args.display_name or args.username,
                    role=args.role,
                    password_hash=hash_password(password),
                    is_active=True,
                )
            )
            db.commit()
            print(f"관리자 '{args.username}' ({args.role}) 계정을 생성했습니다.")


def main() -> None:
    parser = argparse.ArgumentParser(description="CODEON PHOTOBOOTH CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init-db", help="테이블 생성 및 기본 데이터 초기화")
    p_init.set_defaults(func=cmd_init_db)

    p_admin = sub.add_parser("create-admin", help="관리자 또는 운영자 계정 생성/갱신")
    p_admin.add_argument("--username", required=True)
    p_admin.add_argument("--display-name", default="")
    p_admin.add_argument("--role", choices=["super_admin", "operator"], default="super_admin")
    p_admin.add_argument("--password", default="")
    p_admin.set_defaults(func=cmd_create_admin)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
