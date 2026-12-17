ALTER TABLE products
  ADD COLUMN IF NOT EXISTS sale_unit text,
  ADD COLUMN IF NOT EXISTS sale_unit_quantity integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS purchase_package_name text,
  ADD COLUMN IF NOT EXISTS purchase_package_sale_unit_count integer,
  ADD COLUMN IF NOT EXISTS purchase_package_price integer;

UPDATE products
SET sale_unit = unit
WHERE sale_unit IS NULL OR btrim(sale_unit) = '';

UPDATE products
SET sale_unit_quantity = 1
WHERE sale_unit_quantity IS NULL OR sale_unit_quantity <= 0;

ALTER TABLE products
  ADD CONSTRAINT products_sale_unit_quantity_positive
  CHECK (sale_unit_quantity > 0) NOT VALID;
