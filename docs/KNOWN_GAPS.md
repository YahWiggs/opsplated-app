# Known gaps (P1 and P2)

- **POS and vendor templates:** only the generic CSV/XLSX templates exist. Specific POS sales exports and broadline vendor invoice layouts need authorized sample files before templates are added.
- **PDF and photo invoices** need `ANTHROPIC_API_KEY`. Without it they are stored and keyed in by hand on the review screen.
- **Malware scanning:** uploads are type-sniffed and active PDF/XLSX content is rejected, but there is no antivirus scan yet.
- **Email:** no email provider is wired up, so there is no email verification, password reset email or team invite email. Owners create team logins with a temporary password and pass it on; the person picks their own on first sign-in.
- **Team logins need an email address** as the sign-in name. Username-only logins for staff without email are not built yet.
- **Recipes for team members:** recipe pages show costs, so they need "Edit ingredients, costs and recipes" or "See sales, purchasing and food cost numbers". A cost-free recipe view for the line is not built yet.
- **Billing:** one plan size per location. There is no screen to add a second location yet; when there is, it must also raise the Stripe subscription quantity. Sales tax is not calculated (Stripe Tax is off).
- **Scheduling:** not built in the app yet; it lives in the Excel toolkit today.
- **Virtual inventory between counts, waste logging, transfers, variance and ordering:** phase P3. On-hand today is "last count + deliveries"; sales usage is not subtracted between counts yet, so count variance is not shown.
- **Cost policy:** deliveries are costed from invoice line totals only; tax and delivery fees are not added to ingredient cost. Credits for damaged goods reduce stock; price-only credits do not change the average cost.
- **Manager-entered costs** on an opening count value that count only; they do not enter the average cost.
- **Item sales:** only the OpsPlated CSV/XLSX template (and common column names). Direct POS product-mix imports need sample exports. Period-total exports (no date per row) use the end date for recipe versions.
- **Sub-recipes** must be measured in the same kind of unit as their yield (weight with weight, volume with volume, or portions).
- **Multi-location:** ingredients and recipes are shared across a company; stock and counts are per location. Transfers between locations are not built yet.
