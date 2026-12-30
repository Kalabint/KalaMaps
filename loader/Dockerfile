FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir --root-user-action=ignore -r requirements.txt

COPY . .
# The demo data of an empty KalaMaps (demo_import.py).
COPY --from=demo demo_people.py demo_archive.py archive.xz ./demo/
RUN chmod +x start.sh

EXPOSE 5003

CMD ["./start.sh"]
