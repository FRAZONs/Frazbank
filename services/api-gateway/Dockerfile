FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY bank_common ./bank_common
COPY bank_services ./bank_services
COPY prompts ./prompts
EXPOSE 8000
