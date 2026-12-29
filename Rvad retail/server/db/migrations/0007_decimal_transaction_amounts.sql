ALTER TABLE sale_transactions
  ALTER COLUMN total_price_buy TYPE numeric(14, 2) USING total_price_buy::numeric(14, 2),
  ALTER COLUMN total_before_discount TYPE numeric(14, 2) USING total_before_discount::numeric(14, 2),
  ALTER COLUMN total_discount TYPE numeric(14, 2) USING total_discount::numeric(14, 2),
  ALTER COLUMN final_price TYPE numeric(14, 2) USING final_price::numeric(14, 2),
  ALTER COLUMN paid_cash TYPE numeric(14, 2) USING paid_cash::numeric(14, 2),
  ALTER COLUMN paid_card TYPE numeric(14, 2) USING paid_card::numeric(14, 2),
  ALTER COLUMN paid_debt TYPE numeric(14, 2) USING paid_debt::numeric(14, 2);

ALTER TABLE storefront_stock_requests
  ALTER COLUMN total_price TYPE numeric(14, 2) USING total_price::numeric(14, 2);

ALTER TABLE debt_payments
  ALTER COLUMN amount TYPE numeric(14, 2) USING amount::numeric(14, 2);

ALTER TABLE business_expenses
  ALTER COLUMN amount TYPE numeric(14, 2) USING amount::numeric(14, 2);
