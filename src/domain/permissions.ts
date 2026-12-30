/**
 * The permission catalog and role defaults. Pure data, safe to import from client components.
 *
 * Owners always have every permission. Every other role gets the organization's checklist for that
 * role (set by an owner on the Team page), or the defaults below until an owner changes it. A single
 * person can also be given their own checklist, which replaces their role's.
 */

export type Role = "owner" | "manager" | "shift_lead" | "employee" | "viewer";

export const ROLES: Role[] = ["owner", "manager", "shift_lead", "employee", "viewer"];
/** Roles whose checklist an owner can edit. */
export const CONFIGURABLE_ROLES: Exclude<Role, "owner">[] = ["manager", "shift_lead", "employee", "viewer"];

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner",
  manager: "Manager",
  shift_lead: "Shift lead",
  employee: "Team member",
  viewer: "Accountant (view only)",
};

export const ROLE_BLURB: Record<Role, string> = {
  owner: "Sees and can change everything, including logins and what each role can do.",
  manager: "Runs the store. You choose what managers can see and do.",
  shift_lead: "Leads a shift. Usually kitchen tasks plus invoice upload.",
  employee: "Day-to-day kitchen tasks like temp logs, prep and checklists.",
  viewer: "Read-only numbers for a bookkeeper or accountant.",
};

/** Higher wins when someone has more than one membership that covers a location. */
export const ROLE_RANK: Record<Role, number> = { owner: 5, manager: 4, viewer: 3, shift_lead: 2, employee: 1 };

export const PERMISSIONS = [
  "location:read",
  "reports:read",
  "reports:export",
  "sales:import",
  "sales:approve",
  "invoice:upload",
  "invoice:review",
  "invoice:approve",
  "invoice:duplicate_override",
  "labor:read",
  "labor:manage",
  "inventory:count",
  "inventory:approve",
  "inventory:manage",
  "kitchen:temps",
  "kitchen:prep",
  "kitchen:checklists",
  "kitchen:schedule",
  "kitchen:requests",
  "kitchen:waste",
  "kitchen:orders",
  "kitchen:log",
  "ops:manage",
  "settings:manage",
  "members:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(v: unknown): v is Permission {
  return typeof v === "string" && (PERMISSIONS as readonly string[]).includes(v);
}

export interface PermissionItem {
  key: Permission;
  label: string;
  help?: string;
  /** Checking this also checks these (and unchecking them unchecks this). */
  requires?: Permission[];
}

export interface PermissionGroup {
  title: string;
  items: PermissionItem[];
}

/** What owners see on the checklist, in order. `location:read` and duplicate override are implied, not listed. */
export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    title: "Sales, costs and reports",
    items: [
      { key: "reports:read", label: "See sales, purchasing and food cost numbers", help: "Overview dashboard, reports, sales forecast, budget and end-of-day totals." },
      { key: "reports:export", label: "Export reports and recipes to CSV", requires: ["reports:read"] },
      { key: "sales:import", label: "Import and enter sales" },
      { key: "sales:approve", label: "Approve sales reports", requires: ["sales:import"] },
    ],
  },
  {
    title: "Invoices",
    items: [
      { key: "invoice:upload", label: "Upload invoices", help: "Snap or upload an invoice when a delivery arrives." },
      { key: "invoice:review", label: "Review and fix invoices", requires: ["invoice:upload"] },
      { key: "invoice:approve", label: "Approve and post invoices", help: "Includes overriding a duplicate warning.", requires: ["invoice:review"] },
    ],
  },
  {
    title: "Labor and tips",
    items: [
      { key: "labor:read", label: "See labor cost, wages and tips" },
      { key: "labor:manage", label: "Import labor files, set pay rates and split tips", requires: ["labor:read"] },
    ],
  },
  {
    title: "Inventory and recipes",
    items: [
      { key: "inventory:count", label: "Take inventory counts" },
      { key: "inventory:approve", label: "Approve counts", requires: ["inventory:count"] },
      { key: "inventory:manage", label: "Edit ingredients, costs and recipes" },
    ],
  },
  {
    title: "Kitchen",
    items: [
      { key: "kitchen:temps", label: "Temp logs: see them and take temps" },
      { key: "kitchen:prep", label: "Prep sheet: create it, enter counts and mark prep made" },
      { key: "kitchen:checklists", label: "Checklists: see them and tick off tasks" },
      { key: "kitchen:schedule", label: "Schedule: see it and set their availability" },
      { key: "kitchen:requests", label: "Send time-off and shift-swap requests" },
      { key: "kitchen:waste", label: "Log waste" },
      { key: "kitchen:orders", label: "Order guide: enter on-hand counts and orders" },
      { key: "kitchen:log", label: "Read and write in the manager log book" },
      {
        key: "ops:manage",
        label: "Run the kitchen",
        help: "Set up temp items, prep, checklists and the order guide, write the schedule, answer requests, sign off temp logs, fix past days' temps and close out the day.",
      },
    ],
  },
  {
    title: "Admin",
    items: [
      { key: "settings:manage", label: "Change location settings" },
      { key: "members:manage", label: "Add and manage team logins", help: "Managers can only add or change people below manager, and only give access they have themselves." },
    ],
  },
];

export const KITCHEN_TABS = ["temps", "prep", "checklists", "schedule", "requests", "waste", "orders", "log"] as const;
export type KitchenTab = (typeof KITCHEN_TABS)[number];
export const kitchenPermission = (tab: KitchenTab) => `kitchen:${tab}` as Permission;

const ALL_KITCHEN: Permission[] = KITCHEN_TABS.map(kitchenPermission);

/** Used until an owner saves a checklist for the role. */
export const DEFAULT_GRANTS: Record<Exclude<Role, "owner">, Permission[]> = {
  manager: [
    "reports:read", "reports:export", "sales:import", "sales:approve", "invoice:upload", "invoice:review", "invoice:approve",
    "labor:read", "labor:manage", "inventory:count", "inventory:approve", "inventory:manage", ...ALL_KITCHEN, "ops:manage", "settings:manage",
  ],
  shift_lead: ["invoice:upload", "inventory:count", ...ALL_KITCHEN],
  employee: ["inventory:count", "kitchen:temps", "kitchen:prep", "kitchen:checklists", "kitchen:schedule", "kitchen:requests", "kitchen:waste", "kitchen:orders"],
  viewer: ["reports:read", "reports:export", "labor:read"],
};

const IMPLIED: Partial<Record<Permission, Permission[]>> = {
  "invoice:approve": ["invoice:duplicate_override"],
};

/**
 * Clean a checklist before saving or using it: drop unknown keys, add what a checked item requires,
 * add implied permissions, and always include `location:read`. Sorted in catalog order.
 */
export function normalizePermissions(input: readonly unknown[]): Permission[] {
  const set = new Set<Permission>(input.filter(isPermission));
  set.delete("invoice:duplicate_override");
  const byKey = new Map(PERMISSION_GROUPS.flatMap((g) => g.items).map((i) => [i.key, i]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of [...set]) {
      for (const r of byKey.get(p)?.requires ?? []) {
        if (!set.has(r)) {
          set.add(r);
          changed = true;
        }
      }
    }
  }
  for (const p of [...set]) for (const i of IMPLIED[p] ?? []) set.add(i);
  set.add("location:read");
  return PERMISSIONS.filter((p) => set.has(p));
}

export function permissionLabel(p: Permission): string {
  for (const g of PERMISSION_GROUPS) for (const i of g.items) if (i.key === p) return i.label;
  return p;
}
