/** Every feature shown in the home page click-through. Screens are of a made-up restaurant. */
export interface Feature {
  group: "Kitchen" | "People" | "Money";
  /** File in /public/landing, without the extension. */
  image: string;
  name: string;
  line: string;
}

export const FEATURE_GROUPS = ["Kitchen", "People", "Money"] as const;

/** Keep the groups together and in the order above: the slides follow this list. */
export const FEATURES: Feature[] = [
  { group: "Kitchen", image: "temps", name: "Temp logs", line: "Readings turn green or red as you type. Every miss needs a fix written down." },
  { group: "Kitchen", image: "counts", name: "Inventory", line: "What you have and what it's worth, counted by case, pack or unit." },
  { group: "Kitchen", image: "recipes", name: "Recipes", line: "Every ingredient and its cost, down to the cost of one plate." },
  { group: "Kitchen", image: "prep", name: "Prep sheet", line: "What to make today, worked out from recent sales and what's on hand." },
  { group: "Kitchen", image: "waste", name: "Waste log", line: "What got thrown out, why, and what it cost you." },
  { group: "People", image: "schedule", name: "Schedule", line: "Drag shifts and see hours, labor cost and warnings while you build the week." },
  { group: "People", image: "labor", name: "Labor", line: "Import time cards or payroll and get labor cost as a share of sales." },
  { group: "People", image: "tips", name: "Tip splits", line: "Split tips by hours worked, down to the cent, and track what's been paid." },
  { group: "People", image: "checklists", name: "Checklists", line: "Opening, closing and cleaning by position, with initials and times." },
  { group: "People", image: "team", name: "Team logins", line: "Give everyone a login and choose what each role can see." },
  { group: "Money", image: "overview", name: "Overview", line: "Last week next to your year to date: sales, purchasing, average check and best sellers." },
  { group: "Money", image: "invoices", name: "Invoices", line: "Upload vendor invoices. The app checks the math and blocks duplicates before they count." },
  { group: "Money", image: "sales", name: "Sales", line: "Import your POS sales reports or type them in, by day or by week." },
  { group: "Money", image: "foodcost", name: "Food cost", line: "What you really spent against what your recipes say you should have." },
  { group: "Money", image: "budget", name: "Budget", line: "Repairs, equipment and upgrades you know are coming, by priority." },
];
