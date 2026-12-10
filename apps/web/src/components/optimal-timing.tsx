"use client";

import { ClockIcon, GlobeIcon, SunIcon } from "lucide-react";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";

const timeSlots = [
  { time: "8–9 AM",     score: 82, label: "Early Morning"   },
  { time: "9–11 AM",    score: 96, label: "Peak Window"     },
  { time: "11 AM–1 PM", score: 74, label: "Late Morning"    },
  { time: "1–3 PM",     score: 61, label: "Afternoon Dip"   },
  { time: "3–5 PM",     score: 78, label: "Late Afternoon"  },
  { time: "5–7 PM",     score: 68, label: "Evening Window" },
];

const timezones = [
  { name: "Eastern (EST/EDT)", active: 1240 },
  { name: "Pacific (PST/PDT)", active: 980  },
  { name: "Central (CST/CDT)", active: 760  },
  { name: "Mountain (MST/MDT)", active: 310 },
];

export function OptimalTiming() {
  return (
    <Card>
      <CardHeader className="p-3 pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-1">
            <ClockIcon className="size-3" />
            Optimal Timing
          </CardTitle>
          <Badge variant="secondary" className="text-[10px] px-1 h-4 gap-1">
            <SunIcon className="size-2" />
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="p-3 pt-1">
        <div className="flex flex-col gap-2">
          {timeSlots.map((slot) => (
            <div key={slot.label} className="flex items-center gap-2">
              <div className="w-16 text-[10px]">
                <span className="font-medium">{slot.time}</span>
              </div>
              <div className="flex-1 flex items-center gap-1">
                <Progress value={slot.score} className="h-1 flex-1" />
                <span className="text-[10px] font-medium w-6 text-right">
                  {slot.score}%
                </span>
              </div>
            </div>
          ))}
        </div>
        <div className="border-t mt-2 pt-2">
          <p className="text-[10px] font-medium text-muted-foreground flex items-center gap-1 mb-1">
            <GlobeIcon className="size-2" />
            Timezones
          </p>
          <div className="flex flex-col gap-1">
            {timezones.map((tz) => (
              <div key={tz.name} className="flex items-center justify-between">
                <span className="text-[10px] truncate">{tz.name.split(" ")[0]}</span>
                <span className="text-[10px] font-medium">{tz.active.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
