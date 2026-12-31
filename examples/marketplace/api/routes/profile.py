from fastapi import APIRouter, Cookie, HTTPException
from ..services.sessions import session_owner
from ..database import connect

router = APIRouter()


@router.get("/api/profile")
def profile(session: str = Cookie(default="")):
    owner = session_owner(session)
    if not owner:
        raise HTTPException(401, "Sign in required")
    with connect() as db:
        row = db.execute(
            "SELECT name FROM users WHERE id = %s", (owner,)
        ).fetchone()
        if not row:
            raise HTTPException(404, "Unknown user")
        return {"name": row[0]}
