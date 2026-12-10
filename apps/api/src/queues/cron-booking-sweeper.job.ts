import { runBookingSweeper } from "../services/booking/sweeper.js";
export const CRON_BOOKING_SWEEPER_JOB = "cron:booking-sweeper";
/** Every minute: expire holds, reconcile bookings stuck in pending, retry undelivered calendar writes. Idempotent. */
export async function runCronBookingSweeperJob(_db: unknown, log: any) {
    log.info("Running cron:booking-sweeper");
    return runBookingSweeper(log);
}
