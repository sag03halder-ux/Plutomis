import nodemailer from "nodemailer";
export async function testEmailConnection(input, log) {
    try {
        const transporter = nodemailer.createTransport({
            host: input.smtp_host,
            port: input.smtp_port,
            secure: input.smtp_secure,
            auth: {
                user: input.smtp_user,
                pass: input.smtp_pass,
            },
        });
        await transporter.verify();
        log.info({ smtp_host: input.smtp_host, smtp_port: input.smtp_port }, "SMTP connection test successful");
        return { success: true, connected: true };
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn({ smtp_host: input.smtp_host, error: msg }, "SMTP connection test failed");
        // FIXED: Return success:false on connection failure (matching v1 behavior)
        return { success: false, connected: false, error: msg };
    }
}
