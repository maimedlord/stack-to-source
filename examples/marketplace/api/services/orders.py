from psycopg.types.json import Jsonb


def create_order(db, items):
    """Write the order in the same transaction as the reservation."""
    lines = [item.model_dump() for item in items]
    row = db.execute(
        "INSERT INTO orders (items) VALUES (%s) RETURNING id",
        (Jsonb(lines),),
    ).fetchone()
    return row[0]
