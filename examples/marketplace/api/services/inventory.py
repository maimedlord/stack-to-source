def reserve_stock(db, sku: str, quantity: int) -> bool:
    """Reserve only if the entire quantity is available."""
    if quantity <= 0:
        return False

    result = db.execute(
        """
        UPDATE products
           SET stock = stock - %s
         WHERE sku = %s AND stock >= %s
        """,
        (quantity, sku, quantity),
    )
    return result.rowcount == 1


def find_products(db, query: str):
    rows = db.execute(
        """
        SELECT sku, name, price FROM products
         WHERE name ILIKE %s
         ORDER BY name LIMIT 50
        """,
        (f"%{query}%",),
    )
    return [dict(zip(("sku", "name", "price"), row)) for row in rows]
