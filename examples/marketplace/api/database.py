import psycopg


def connect():
    return psycopg.connect("postgresql://postgres:5432/orbit")
