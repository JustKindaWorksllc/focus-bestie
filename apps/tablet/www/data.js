/* Focus Buddy v1.4.4 - seed data & lookup tables */
(function(){
"use strict";
window.FOCUS_DEFAULTS = {
  childName: "Alex",
  buddyName: "Buddy",
  checkinQuestions: [
    "how's {task} going?",
    "are you making progress on {task}?",
    "do you need a break from {task}?",
    "how do you feel about {task}?",
    "are you stuck on {task}?",
    "what part of {task} is hardest right now?"
  ],
  offlineButtons: [
    { id: "done", label: "Done!", emoji: "\u2705", heard: "I'm done" },
    { id: "notyet", label: "Not yet", emoji: "\u23F3", heard: "not yet" },
    { id: "help", label: "Help", emoji: "\u{1F75A}", heard: "I need help" },
    { id: "great", label: "Doing great!", emoji: "\u{1F642}", heard: "I'm doing great" },
    { id: "break", label: "Need a break", emoji: "\u2615", heard: "I need a break" },
    { id: "stuck", label: "I'm stuck", emoji: "\u{1F633}", heard: "I'm stuck" }
  ],
  defaultTasks: [
    { name: "Homework", deadline: { type: "duration", minutes: 45 } },
    { name: "Reading", deadline: { type: "duration", minutes: 30 } },
    { name: "Practice", deadline: { type: "duration", minutes: 20 } },
    { name: "Chore time", deadline: { type: "duration", minutes: 15 } }
  ]
};
})();
