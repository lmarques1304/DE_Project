const nodemailer = require("nodemailer");

async function sendEmail({ to, subject, text, html }) {
    const user = process.env.GMAIL_USER;
    const password = process.env.GMAIL_APP_PASSWORD;

    if (!user || !password) {
        throw new Error("Email service is not configured.");
    }

    const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: {
            user,
            pass: password.replace(/\s/g, "")
        }
    });

    return transporter.sendMail({
        from: `"Uc Connect" <${user}>`,
        to,
        subject,
        text,
        html
    });
}

module.exports = { sendEmail };
