import { KITCHEN_TABS, kitchenPermission } from "@/domain/permissions";
import { can, canAny, LocationContext } from "./access";

/** Which sections a login can open, for menus. Each page still checks on its own. */
export interface NavAccess {
  overview: boolean;
  invoices: boolean;
  invoiceUpload: boolean;
  sales: boolean;
  inventory: boolean;
  inventoryManage: boolean;
  count: boolean;
  recipes: boolean;
  kitchen: boolean;
  temps: boolean;
  schedule: boolean;
  labor: boolean;
  reports: boolean;
  team: boolean;
  settings: boolean;
}

export function navAccess(ctx: LocationContext): NavAccess {
  const kitchenTabs = KITCHEN_TABS.some((t) => can(ctx, kitchenPermission(t)));
  return {
    overview: can(ctx, "reports:read"),
    invoices: canAny(ctx, "invoice:upload", "invoice:review", "invoice:approve"),
    invoiceUpload: can(ctx, "invoice:upload"),
    sales: canAny(ctx, "sales:import", "sales:approve", "reports:read"),
    inventory: canAny(ctx, "inventory:count", "inventory:approve", "inventory:manage"),
    inventoryManage: can(ctx, "inventory:manage"),
    count: can(ctx, "inventory:count"),
    recipes: canAny(ctx, "inventory:manage", "reports:read"),
    kitchen: kitchenTabs || can(ctx, "ops:manage"),
    temps: can(ctx, "kitchen:temps") || can(ctx, "ops:manage"),
    schedule: canAny(ctx, "kitchen:schedule", "kitchen:requests", "ops:manage"),
    labor: can(ctx, "labor:read"),
    reports: can(ctx, "reports:read"),
    team: can(ctx, "members:manage"),
    settings: can(ctx, "settings:manage"),
  };
}
