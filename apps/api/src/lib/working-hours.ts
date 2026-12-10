export const TIMEZONE_MAP: Record<string, string> = {
    "UTC-12:00": "Etc/GMT+12",
    "UTC-11:00": "Pacific/Midway",
    "UTC-10:00": "Pacific/Honolulu",
    "UTC-09:00": "America/Anchorage",
    "UTC-08:00": "America/Los_Angeles",
    "UTC-07:00": "America/Denver",
    "UTC-06:00": "America/Chicago",
    "UTC-05:00": "America/New_York",
    "UTC-04:00": "America/Caracas",
    "UTC-03:30": "America/St_Johns",
    "UTC-03:00": "America/Sao_Paulo",
    "UTC-02:00": "Etc/GMT+2",
    "UTC-01:00": "Atlantic/Azores",
    "UTC+00:00": "Europe/London",
    "UTC+01:00": "Europe/Berlin",
    "UTC+02:00": "Europe/Athens",
    "UTC+03:00": "Europe/Moscow",
    "UTC+03:30": "Asia/Tehran",
    "UTC+04:00": "Asia/Dubai",
    "UTC+04:30": "Asia/Kabul",
    "UTC+05:00": "Asia/Karachi",
    "UTC+05:30": "Asia/Kolkata",
    "UTC+05:45": "Asia/Kathmandu",
    "UTC+06:00": "Asia/Dhaka",
    "UTC+06:30": "Asia/Yangon",
    "UTC+07:00": "Asia/Bangkok",
    "UTC+08:00": "Asia/Shanghai",
    "UTC+08:45": "Australia/Eucla",
    "UTC+09:00": "Asia/Tokyo",
    "UTC+09:30": "Australia/Darwin",
    "UTC+10:00": "Australia/Sydney",
    "UTC+10:30": "Australia/Lord_Howe",
    "UTC+11:00": "Pacific/Noumea",
    "UTC+12:00": "Pacific/Auckland",
    "UTC+12:45": "Pacific/Chatham",
    "UTC+13:00": "Pacific/Apia",
    "UTC+14:00": "Pacific/Kiritimati",
};
export function convertTimezone(timezone) {
    if (!timezone)
        return "UTC";
    if (!timezone.startsWith("UTC"))
        return timezone;
    return TIMEZONE_MAP[timezone] || "UTC";
}
export function isWithinWorkingHours(campaign) {
    if (!campaign.working_hours)
        return true;
    let workingHours;
    try {
        if (typeof campaign.working_hours === "string") {
            let parsed = JSON.parse(campaign.working_hours);
            while (typeof parsed === "string") {
                parsed = JSON.parse(parsed);
            }
            workingHours = parsed;
        }
        else {
            workingHours = campaign.working_hours;
        }
    }
    catch {
        return true;
    }
    if (!workingHours || typeof workingHours !== "object")
        return true;
    const ianaTimezone = convertTimezone(campaign.schedule_timezone || "UTC");
    try {
        const formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: ianaTimezone,
            weekday: "long",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23", // hour12:false prints midnight as "24" in V8, which failed every schedule from 00:00 to 00:59
        });
        const parts = formatter.formatToParts(new Date());
        const getPart = (type) => parts.find((p) => p.type === type)?.value;
        const dayOfWeek = getPart("weekday")?.toLowerCase();
        const currentHour = parseInt(getPart("hour") || "0", 10);
        const currentMinute = parseInt(getPart("minute") || "0", 10);
        const daySchedule = dayOfWeek ? workingHours[dayOfWeek] : undefined;
        if (!daySchedule?.active)
            return false;
        const [startHour, startMinute] = (daySchedule.from || "0:0").split(":").map(Number);
        const [endHour, endMinute] = (daySchedule.to || "23:59").split(":").map(Number);
        const isAfterStart = currentHour > startHour ||
            (currentHour === startHour && currentMinute >= startMinute);
        const isBeforeEnd = currentHour < endHour ||
            (currentHour === endHour && currentMinute <= endMinute);
        return isAfterStart && isBeforeEnd;
    }
    catch {
        return false;
    }
}
