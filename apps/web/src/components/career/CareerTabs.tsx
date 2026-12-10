import { useLocation } from "react-router-dom";
import { RouteTabs } from "@/components/ds";

/** The four Career pages as tabs under each page header, so the suite is one place on a phone as well as on a desktop. */
export function CareerTabs() {
  const { pathname } = useLocation();
  const is = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
  return (
    <RouteTabs
      label="Career"
      tabs={[
        { label: "Overview", to: "/career", active: pathname === "/career" || pathname === "/career/" },
        { label: "Find jobs", to: "/career/jobs", active: is("/career/jobs") },
        { label: "Tracker", to: "/career/tracker", active: is("/career/tracker") || is("/career/applications") },
        { label: "Profile", to: "/career/profile", active: is("/career/profile") },
      ]}
    />
  );
}
