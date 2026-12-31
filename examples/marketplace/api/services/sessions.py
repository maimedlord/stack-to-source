import redis

cache = redis.Redis.from_url("redis://redis:6379/0", decode_responses=True)


def session_owner(session_id: str):
    if not session_id:
        return None
    return cache.get(f"session:{session_id}")
