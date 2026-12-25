/**
 * Starter cleaning and stocking checklists for a bakery-deli style store, by shift and
 * position. A manager loads them with one button and then edits, removes or adds tasks.
 * Each task is "Section: Task".
 */

export const SHIFTS = [
  { key: "open", label: "Open" },
  { key: "mid", label: "Mid" },
  { key: "close", label: "Close" },
  { key: "weekly", label: "Weekly" },
] as const;

export const POSITIONS = [
  { key: "line", label: "Line / sandwich" },
  { key: "prep", label: "Prep / bake" },
  { key: "front", label: "Front / register" },
  { key: "dish", label: "Dish" },
  { key: "manager", label: "Manager" },
] as const;

export const shiftLabel = (k: string | null) => SHIFTS.find((s) => s.key === k)?.label ?? "Any shift";
export const positionLabel = (k: string | null) => POSITIONS.find((p) => p.key === k)?.label ?? "Everyone";

export interface ChecklistTemplate {
  shift: string;
  position: string | null;
  dueTime: string | null;
  tasks: string[];
}

export const STARTER_CHECKLISTS: ChecklistTemplate[] = [
  // ---------------------------------------------------------------- Open
  {
    shift: "open",
    position: "line",
    dueTime: "10:30",
    tasks: [
      "Setup: Turn on ovens, toasters and hot wells; check they reach temp",
      "Setup: Sanitize make table, cutting boards and knives",
      "Setup: Fill sanitizer buckets and test strength with a test strip",
      "Setup: Set out clean towels, gloves and portion scales",
      "Stocking: Pull meats and cheeses from the walk-in, label and date",
      "Stocking: Fill the make table: veggies, sauces, spreads (first in, first out)",
      "Stocking: Stock wrap, sandwich paper, bags, boats and to-go containers",
      "Stocking: Stock chips and sides at the line",
      "Food safety: Take the opening temp check on the Temp logs page",
    ],
  },
  {
    shift: "open",
    position: "prep",
    dueTime: "10:00",
    tasks: [
      "Bake: Pull dough and proof per the bake chart",
      "Bake: Bake the day's bread and buns; let cool on racks",
      "Bake: Bake cookies and desserts for the case",
      "Prep: Slice tomatoes, onions, lettuce and other veggies per the prep sheet",
      "Prep: Slice meats and cheeses to par; label and date everything",
      "Prep: Heat soups to 165°F before moving to the soup well",
      "Cleaning: Clean and sanitize the slicer after each product",
      "Stocking: Rotate the walk-in (oldest to the front) and toss anything expired",
    ],
  },
  {
    shift: "open",
    position: "front",
    dueTime: "10:30",
    tasks: [
      "Lobby: Take chairs down; wipe and sanitize tables and chairs",
      "Lobby: Sweep the lobby and check the parking lot and entrance for trash",
      "Lobby: Clean front door glass and windows",
      "Drinks: Fill ice bin; brew tea; check soda CO2 and syrup",
      "Drinks: Stock cups, lids, straws and napkins",
      "Restrooms: Check restrooms: toilet paper, soap, paper towels, trash",
      "Register: Count the opening drawer and sign in to the register",
      "Display: Fill the cookie and dessert case; check prices and labels",
      "Display: Turn on lobby lights, music and the open sign",
    ],
  },
  {
    shift: "open",
    position: "dish",
    dueTime: "10:30",
    tasks: [
      "Setup: Fill 3-compartment sink (wash, rinse, sanitize) and test sanitizer",
      "Setup: Check dish machine temp or chemical levels",
      "Cleaning: Put away clean dishes from last night",
      "Stocking: Stock clean pans, lids and utensils at the line and prep",
      "Trash: Empty any trash left from close; put in new liners",
    ],
  },
  {
    shift: "open",
    position: "manager",
    dueTime: "10:45",
    tasks: [
      "Safety: Walk the store: doors, lights, equipment and anything broken",
      "Food safety: Check the walk-in, reach-ins and freezer temps",
      "Money: Count the safe and set up the drawers",
      "Team: Check the schedule and assign positions",
      "Team: Review the manager log book from last night",
      "Ordering: Check deliveries and receiving temps; put away right away",
      "Food safety: Make sure every opening temp check is logged with initials",
    ],
  },

  // ---------------------------------------------------------------- Mid
  {
    shift: "mid",
    position: "line",
    dueTime: "16:00",
    tasks: [
      "Cleaning: Wipe and sanitize the make table and cutting boards",
      "Cleaning: Change sanitizer buckets (every 2 to 4 hours)",
      "Cleaning: Wipe ovens and toaster fronts; clear crumbs",
      "Stocking: Restock meats, cheeses and veggies after the lunch rush",
      "Stocking: Restock paper, wrap, bags and to-go containers",
      "Food safety: Toss anything past its time or use-by label",
      "Food safety: Take the midday temp check on the Temp logs page",
    ],
  },
  {
    shift: "mid",
    position: "prep",
    dueTime: "16:00",
    tasks: [
      "Prep: Prep for the dinner rush per the prep sheet",
      "Bake: Bake a second round of bread if needed",
      "Cleaning: Clean the slicer and prep tables",
      "Stocking: Restock the line from the walk-in",
      "Cleaning: Sweep and mop the prep area",
    ],
  },
  {
    shift: "mid",
    position: "front",
    dueTime: "16:00",
    tasks: [
      "Lobby: Wipe tables and chairs after the lunch rush",
      "Lobby: Sweep the lobby; spot-mop spills",
      "Lobby: Empty lobby trash and recycling if over half full",
      "Drinks: Clean the drink station; refill ice, cups, lids and straws",
      "Drinks: Brew fresh tea",
      "Restrooms: Check and clean restrooms; restock",
      "Display: Restock the dessert case and chips",
    ],
  },
  {
    shift: "mid",
    position: "dish",
    dueTime: "16:00",
    tasks: [
      "Cleaning: Wash, rinse and sanitize all lunch dishes",
      "Cleaning: Drain and refill the 3-compartment sink",
      "Stocking: Return clean pans and utensils to the line",
      "Trash: Take out kitchen trash and break down boxes",
    ],
  },
  {
    shift: "mid",
    position: "manager",
    dueTime: "16:30",
    tasks: [
      "Money: Pull extra cash from the drawers to the safe",
      "Team: Check breaks are being taken",
      "Food safety: Make sure the midday temp checks are done",
      "Ordering: Count for tomorrow's order on the Order guide page",
      "Team: Shift change handoff; note anything in the log book",
    ],
  },

  // ---------------------------------------------------------------- Close
  {
    shift: "close",
    position: "line",
    dueTime: null,
    tasks: [
      "Food safety: Take the closing temp check on the Temp logs page",
      "Breakdown: Wrap, label and date leftover product; move to the walk-in",
      "Breakdown: Toss anything past its use-by date and log it on the Waste page",
      "Cleaning: Empty and clean the make table rails and inserts",
      "Cleaning: Clean ovens, toasters and hot wells; turn off equipment",
      "Cleaning: Wash and sanitize cutting boards, knives and utensils",
      "Cleaning: Wipe walls, shelves and the sneeze guard at the line",
      "Floor: Sweep and mop under and behind the line",
      "Stocking: Restock paper and to-go supplies for the morning",
    ],
  },
  {
    shift: "close",
    position: "prep",
    dueTime: null,
    tasks: [
      "Cleaning: Break down and deep clean the slicer",
      "Cleaning: Clean and sanitize prep tables and sinks",
      "Bake: Pull dough for tomorrow per the bake chart",
      "Stocking: Organize the walk-in; cover, label and date everything",
      "Floor: Sweep and mop the prep area and walk-in floor",
      "Food safety: Make sure the walk-in door is shut and the temp is good",
    ],
  },
  {
    shift: "close",
    position: "front",
    dueTime: null,
    tasks: [
      "Lobby: Wipe and sanitize all tables and chairs; put chairs up",
      "Lobby: Sweep and mop the lobby",
      "Lobby: Empty all lobby trash and recycling; new liners",
      "Drinks: Clean the drink station: nozzles, drip trays and the ice bin lid",
      "Drinks: Restock cups, lids, straws and napkins for the morning",
      "Restrooms: Clean toilets, sinks, mirrors and floors; restock",
      "Display: Empty the dessert case; wrap or toss per policy; wipe the glass",
      "Register: Wipe down the register area and card readers",
    ],
  },
  {
    shift: "close",
    position: "dish",
    dueTime: null,
    tasks: [
      "Cleaning: Wash, rinse and sanitize every dish",
      "Cleaning: Drain and clean the 3-compartment sink and dish machine",
      "Cleaning: Clean the floor drains and sink strainers",
      "Trash: Take out all trash and cardboard; rinse the cans",
      "Floor: Sweep and mop the dish area and back of house",
      "Stocking: Put away clean dishes; set up for the morning",
    ],
  },
  {
    shift: "close",
    position: "manager",
    dueTime: null,
    tasks: [
      "Money: Count drawers and the safe; prepare the deposit",
      "Food safety: Check every closing temp check is logged with initials",
      "Walkthrough: Check every closing checklist is done before staff leave",
      "Walkthrough: Equipment off, walk-in and freezer doors closed",
      "Walkthrough: Back door locked; lights and music off; alarm set",
      "Reports: Fill out the End of day page and sign it",
      "Reports: Note anything for the morning in the manager log book",
    ],
  },

  // ---------------------------------------------------------------- Weekly deep clean
  {
    shift: "weekly",
    position: null,
    dueTime: null,
    tasks: [
      "Kitchen: Delime the dish machine and coffee or tea brewer",
      "Kitchen: Clean oven interiors and racks",
      "Kitchen: Clean hood filters",
      "Kitchen: Pull out and clean behind and under equipment",
      "Kitchen: Wipe down walk-in shelves and the walk-in walls",
      "Kitchen: Clean the ice machine and check for mold",
      "Front: Dust vents, light fixtures and menu boards",
      "Front: Clean baseboards and wall marks in the lobby",
      "Front: Deep clean restroom walls, partitions and vents",
      "Outside: Clean the outside windows and wipe patio furniture",
      "Outside: Clean around the dumpster area",
    ],
  },
];
