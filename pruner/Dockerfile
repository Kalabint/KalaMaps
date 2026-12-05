FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir --root-user-action=ignore -r requirements.txt

COPY . .
RUN chmod +x start.sh

EXPOSE 5002

CMD ["./start.sh"]
