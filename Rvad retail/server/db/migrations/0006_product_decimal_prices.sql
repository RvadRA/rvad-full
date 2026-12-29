ALTER TABLE products
  ALTER COLUMN price_buy TYPE numeric(12, 2) USING price_buy::numeric(12, 2),
  ALTER COLUMN price_sell TYPE numeric(12, 2) USING price_sell::numeric(12, 2),
  ALTER COLUMN price_wholesale TYPE numeric(12, 2) USING price_wholesale::numeric(12, 2),
  ALTER COLUMN purchase_package_price TYPE numeric(12, 2) USING purchase_package_price::numeric(12, 2),
  ALTER COLUMN original_price_sell TYPE numeric(12, 2) USING original_price_sell::numeric(12, 2);
