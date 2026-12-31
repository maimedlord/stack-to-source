from fastapi import APIRouter
from ..database import connect
from ..services.inventory import find_products

router = APIRouter()


@router.get("/api/products")
def search_products(q: str = ""):
    with connect() as db:
        return find_products(db, q)
