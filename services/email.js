async function sendEmail({ to, subject, text, html }) {
    const apiKey = process.env.BREVO_API_KEY;
    const senderEmail = process.env.EMAIL_FROM;

    if (!apiKey || !senderEmail) {
        throw new Error(
            "Email service is not configured."
        );
    }

    const payload = {
        sender: {
            name: "Uc Connect",
            email: senderEmail.trim()
        },
        to: [
            {
                email: to
            }
        ],
        subject
    };

    if (text) {
        payload.textContent = text;
    }

    if (html) {
        payload.htmlContent = html;
    }

    let response;

    try {
        response = await fetch(
            "https://api.brevo.com/v3/smtp/email",
            {
                method: "POST",
                headers: {
                    "accept": "application/json",
                    "content-type": "application/json",
                    "api-key": apiKey
                },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(15000)
            }
        );
    } catch {
        const error = new Error(
            "Could not connect to the email service."
        );

        error.code = "BREVO_CONNECTION_ERROR";

        throw error;
    }

    if (!response.ok) {
        const error = new Error(
            "The email service could not send the message."
        );

        error.code = `BREVO_HTTP_${response.status}`;

        throw error;
    }

    return response.json().catch(() => null);
}

module.exports = { sendEmail };