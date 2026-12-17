# Known gaps (P1)

- **POS and vendor templates:** only the generic CSV/XLSX templates exist. Specific POS sales exports and broadline vendor invoice layouts need authorized sample files before templates are added.
- **PDF and photo invoices** need `ANTHROPIC_API_KEY`. Without it they are stored and keyed in by hand on the review screen.
- **Malware scanning:** uploads are type-sniffed and active PDF/XLSX content is rejected, but there is no antivirus scan yet.
- **Email:** no email provider is wired up, so there is no email verification, password reset email or team invite email.
- **Team management:** no UI yet for inviting users or changing roles (the permission model is in place).
- **Billing:** no subscription billing yet.
- **Scheduling:** not built in the app yet; it lives in the Excel toolkit today.
- **Inventory, recipes and actual food cost:** phase P2, next. The calculation engine for these already exists and is tested (`src/domain/costEngine.ts`).
