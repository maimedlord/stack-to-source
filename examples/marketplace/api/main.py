from fastapi import FastAPI
from .routes import checkout, products, profile

app = FastAPI(title="Orbit Store")
app.include_router(checkout.router)
app.include_router(products.router)
app.include_router(profile.router)
