# Statement Sorter

Upload credit card statements, then assign every charge to a company (Kingmaker, MJW, Just Win, Rainmaker, Personal) with one click or one keystroke. Sort and filter by card, date, month, amount and company; card payments are hidden by default. Export an Excel workbook with monthly totals per company, or a CSV of the current view.

Built with Vite (plain JavaScript), Supabase (database + login) and Netlify (hosting).

## Using it

- **Upload statements:** drop one or more PDF or CSV statements. The reader picks up the card's last 4 digits and matches it to an existing card, or offers a new card name you can edit. Re-uploading a statement never creates duplicates.
- **Assign:** click a company button on a row. Click it again to clear it.
- **Keyboard:** click a row (or press <kbd>↓</kbd>), then press `1` Kingmaker, `2` MJW, `3` Just Win, `4` Rainmaker, `5` Personal, `0` to clear. Focus moves to the next row automatically. Tip: tick **Unassigned** in the Company filter and work down the list.
- **Bulk:** tick rows (or the header box to select everything in view, for example after searching "amazon") and use the bar that appears.
- **Undo:** every assignment shows an Undo button for a few seconds.
- **Cards & statements:** rename a card, remove a bad upload, or delete a card.

### Supported statements

- Chase PDF statements (tested on a United Club statement; totals match the statement to the cent).
- Apple Card PDF statements (tested on a November statement; charges plus the monthly installment equal the statement balance to the cent). Other cardholders' charges are tagged with their name, and only this month's installment is imported, not the original financed amount. Apple Card prints no card number, so the card is matched by name.
- American Express PDF statements (tested on a Platinum statement; charges, fees, interest and payments match to the cent).
- Most other bank PDFs whose transaction lines look like `MM/DD  DESCRIPTION  AMOUNT` work through the same reader.
- Chase, Amex and Apple Card **activity CSV downloads** (Apple Card: Wallet → Card Balance → a month → Export Transactions), for charges since your last statement (for example, the gap between an early-December closing date and year end). Other CSVs with Date, Description and Amount (or Debit/Credit) columns work too. Charges that arrive as negative numbers (Chase, Discover) are flipped automatically.

### Overlapping files

You can upload an activity CSV now and the real PDF statement later, or overlapping date ranges. Transactions already in the app from another file are skipped and keep their company. A match is the same card, the same amount, and a date within 4 days, where the descriptions share a word (or the date is identical). The upload screen shows how many will be skipped before you import.

Amounts are stored as: positive = charge, negative = credit or payment.

## One-time setup

### 1. Supabase

1. Create a project at [supabase.com](https://supabase.com) (free tier is fine).
2. Create the tables, either way:
   - **GitHub integration (automatic):** in **Project Settings → Integrations → GitHub**, connect this repo with working directory `.`, and turn on **Deploy to production** with production branch `main`. Every migration in `supabase/migrations/` is applied on push. To apply the first one, push any commit or redeploy from the Supabase dashboard.
   - **By hand:** **SQL Editor → New query:** paste all of [`supabase/migrations/20261221000000_initial_schema.sql`](supabase/migrations/20261221000000_initial_schema.sql) and click **Run**. It is safe to run more than once.
3. **Authentication → Users → Add user → Create new user:** enter your email and a password and tick **Auto Confirm User**.
4. **Authentication → Sign In / Providers:** turn **off** "Allow new users to sign up", so nobody else can create an account.
5. **Project Settings → API Keys** (or **Data API**): copy the **Project URL** and the **publishable** key (`sb_publishable_…`) or legacy **anon** key. Both are safe in the browser; row level security limits every row to its owner.

### 2. Netlify

1. **Add new site → Import an existing project → GitHub →** `statement-sorter`. The build settings come from `netlify.toml`.
2. **Site configuration → Environment variables:** add
   - `VITE_SUPABASE_URL` = the Project URL
   - `VITE_SUPABASE_ANON_KEY` = the publishable or anon key
3. **Deploys → Trigger deploy.** Open the site and sign in with the user from step 1.3.

## Local development

```sh
npm install
cp .env.example .env    # fill in the two values
npm run dev
```

`VITE_DEMO=1 npm run dev` runs without Supabase, keeping data in the browser only (for testing).

`npm run test:parse -- path/to/statement.pdf` prints what the reader finds in a PDF.

## Changing the companies

Edit `src/companies.js`, then add a new migration file in `supabase/migrations/` that changes the `company` check constraint on `transactions`.
