/* Focus Buddy Parent v1.2.1 - constants */
(function () {
  "use strict";
  window.FBP = {
    POLL_MS: 20000,
    ALERT_TYPES: {
      out_of_time: { label: "Out of Time", icon: "\u23F0", cls: "out_of_time" },
      distress: { label: "Distress", icon: "\uD83C\uDD98", cls: "distress" },
      ignored_checkins: { label: "Ignored Check-ins", icon: "\uD83D\uDD15", cls: "ignored" },
      all_done: { label: "All Done", icon: "\uD83C\uDF89", cls: "all_done" }
    },
    MUTE_OPTIONS: [
      { label: "1 hour", ms: 3600000 },
      { label: "2 hours", ms: 7200000 },
      { label: "4 hours", ms: 14400000 },
      { label: "12 hours", ms: 43200000 },
      { label: "24 hours", ms: 86400000 }
    ],
    TIME_PRESETS: [5, 10, 15]
  };
})();
