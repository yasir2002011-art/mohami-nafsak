# صورة الوكيل الصوتي للنشر على LiveKit Cloud (lk agent create / lk agent deploy).
# الأسرار لا تُكتب هنا: تُضبط في LiveKit Cloud (lk agent update-secrets).
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN useradd --create-home --uid 10001 agent
WORKDIR /home/agent/app
COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt
COPY agent.py .
USER agent
CMD ["python", "agent.py", "start"]
