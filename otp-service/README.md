# PaySphere OTP service (Python)

Small FastAPI service that emails a random 6-digit OTP, keeps only a salted hash, and checks it later.

- A code works for 5 minutes and only once; 5 wrong tries throw it away.
- One request per email every 30 seconds, 5 per hour.
- Every call needs the header `X-Api-Key` (the `OTP_API_KEY` setting). Without it the service answers 401.
- Configure an SMTP server with the settings in `.env.example`.
- The OTP is never returned by the service API. If email delivery fails, the request returns an error.

## Run on your PC

    pip install -r requirements.txt
    copy .env.example .env
    python -m uvicorn main:app --port 8000

Edit `otp-service/.env` with your SMTP host, port, username, password and sender address. Port 587 uses STARTTLS;
port 465 uses implicit TLS. Create a random `OTP_API_KEY` for communication between the PaySphere server and this service.

In `server/.env`, set `OTP_SERVICE_URL=http://127.0.0.1:8000` and set `OTP_SERVICE_KEY` to exactly the same
value as `OTP_API_KEY`. In `client/.env`, set `VITE_OTP_SERVICE=true`. Start the Python service, then restart
the Node server and Vite client. The OTP service must keep running while signing in.

## Run on Kaggle

Upload `kaggle_otp_service.ipynb`, enable Internet, and add `OTP_API_KEY` and your SMTP settings as Kaggle Secrets
(`SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, and `SMTP_FROM`).
Run the cells from top to bottom.
It prints a temporary `trycloudflare.com` address; set that as `OTP_SERVICE_URL` in `server/.env`.
The address changes every run and the session can stop when idle, so this is for demos only.

## Tests

    python -m unittest
