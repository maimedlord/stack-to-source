from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from ..database import connect
from ..services.inventory import reserve_stock
from ..services.orders import create_order

router = APIRouter()


class Line(BaseModel):
    sku: str
    quantity: int = Field(gt=0)


class Basket(BaseModel):
    items: list[Line] = Field(min_length=1)


@router.post("/api/checkout")
def checkout(basket: Basket):
    with connect() as db:
        for line in sorted(basket.items, key=lambda row: row.sku):
            if not reserve_stock(db, line.sku, line.quantity):
                raise HTTPException(409, "Not enough stock")
        order_id = create_order(db, basket.items)
    return {"order_id": order_id}
