import { pool } from "..";
import { REVIEW_STATUS_APPROVED } from "../constant";
import { Role } from "../types";
import { doTransition } from "../utils/doTransition";
import { ErrorHandler } from "../utils/ErrorHandler";
import { isNumber } from "../utils/isNumber";
import { TAG_DETAILS_EXPR } from "./productFilter.service";

const CM_PER_INCH = 2.54;

// Dimensions are stored in cm, the unit the couriers are sent, but the CMS
// edits them in inches, so the single product carries both. Two decimals, as
// a string, the same shape as the DECIMAL cm columns: 10 cm -> "3.94".
const cmToInch = (cm: string | number | null) => {
  const parsed = parseFloat(String(cm));
  return Number.isFinite(parsed) ? (parsed / CM_PER_INCH).toFixed(2) : null;
};

export const getSingleProduct = async (productIdSlug: any, userRole : Role) => {

  const key = isNumber(productIdSlug) ? "p.id" : "p.slug";

  let productsResToReturn: any = {};

  let filter = `WHERE ${key} = $1`;
  let filterValues : (string | number)[] = [productIdSlug];
  let paramCount = 2;

  if(userRole === "User") {
    filter += ` AND p.status = $${paramCount++}`;
    filterValues.push(1);
  }


  await doTransition(async (client) => {
    // 1. Get product info
    const productResult = await client.query(
      `
       WITH product_reviews AS (
          SELECT
            product_id,
            COALESCE(AVG(stars), 0.0) AS rating,
            COUNT(id) AS total_ratings
          FROM reviews
          WHERE status = ${REVIEW_STATUS_APPROVED}
          GROUP BY product_id
        )
        SELECT
          p.*,
          ${TAG_DETAILS_EXPR} AS tag_details,
          c.slug AS category_slug,
          COALESCE(JSON_AGG(pi ORDER BY pi.position ASC) FILTER (WHERE pi.id IS NOT NULL), '[]'::json) AS images,
          MAX(pr.rating) AS rating,
          MAX(pr.total_ratings) AS total_ratings
        FROM products p
        LEFT JOIN product_images pi ON pi.product_id = p.id
        LEFT JOIN categories c ON c.id = p.category_id
        LEFT JOIN product_reviews pr ON pr.product_id = p.id
        ${filter}
        GROUP BY p.id, c.id
      `,
      filterValues
    );

    if (productResult.rows.length === 0) {
      throw new ErrorHandler(404, "Product not found");
    }

    const product = productResult.rows[0];
    const productId = product.id;

    product.length_in = cmToInch(product.length_cm);
    product.breadth_in = cmToInch(product.breadth_cm);
    product.height_in = cmToInch(product.height_cm);

    // 2. Get options with their values
    const optionsResult = await client.query(
      `
                SELECT 
                    po.id as option_id,
                    po.name as option_name,
                    po.position as option_position,
                    pov.id as value_id,
                    pov.value as value_name,
                    pov.position as value_position
                FROM product_options po
                LEFT JOIN product_option_values pov ON po.id = pov.option_id
                WHERE po.product_id = $1
                ORDER BY po.position, pov.position
            `,
      [productId]
    );

    // Structure options
    const optionsMap = new Map<number, any>(); // Option

    optionsResult.rows.forEach((row) => {
      if (!optionsMap.has(row.option_id)) {
        optionsMap.set(row.option_id, {
          id: row.option_id,
          name: row.option_name,
          values: [],
        });
      }

      if (row.value_id) {
        optionsMap.get(row.option_id)?.values.push({
          id: row.value_id,
          value: row.value_name,
        });
      }
    });

    const options = Array.from(optionsMap.values());

    // 3. Get variants with their option values
    const variantsResult = await client.query(
      `
       SELECT 
        pv.id,
        pv.sku,
        pv.price,
        pv.compare_at_price,
        pv.quantity,
        pv.available,
        pov.value as option_value,
        po.name as option_name,
        po.position as option_position,
        COALESCE(JSON_AGG(
          JSON_BUILD_OBJECT(
            'image', pvi.image,
            'alt_tag', pvi.alt_tag,
            'position', pvi.position,
            'type', COALESCE(pvi.type, 'image')
          )
          ORDER BY pvi.position ASC
        ) FILTER (WHERE pvi.image IS NOT NULL), '[]'::json) AS vareient_images
        FROM product_variants pv
        LEFT JOIN variant_option_values vov ON pv.id = vov.variant_id
        LEFT JOIN product_option_values pov ON vov.option_value_id = pov.id
        LEFT JOIN product_options po ON pov.option_id = po.id

        LEFT JOIN product_variant_images pvi ON pvi.product_variant_id = vov.variant_id

        WHERE pv.product_id = $1

        GROUP BY pv.id, pov.id, po.id

        ORDER BY pv.id, po.position        
      `,
      [productId]
    );

    // Structure variants
    const variantsMap = new Map<number, any>();

    variantsResult.rows.forEach((row) => {
      if (!variantsMap.has(row.id)) {
        variantsMap.set(row.id, {
          id: row.id,
          sku: row.sku,
          price: row.price.toString(),
          compareAtPrice: row.compare_at_price
            ? row.compare_at_price.toString()
            : "",
          quantity: row.quantity.toString(),
          available: row.available,
          combination: [],
          images : row.vareient_images ?? []
        });
      }

      if (row.option_value) {
        variantsMap.get(row.id).combination.push(row.option_value);
      }

      if(row.vareient_images) {
        variantsMap.get(row.id).images = row.vareient_images;
      }
    });

    const variants = Array.from(variantsMap.values());

     

    // 4. Combo contents — the other products that physically go in the box.
    // Empty for an ordinary product, which is nearly all of them.
    //
    // Name, image and price are read live rather than snapshotted, because this
    // is the editable record of the combo: the CMS form repopulates from it and
    // the storefront lists what is inside. The frozen copy that documents and
    // stock corrections use is taken separately, at checkout.
    const bundleResult = await client.query(
      `
       SELECT
        b.child_product_id AS product_id,
        b.child_variant_id AS variant_id,
        b.quantity,
        b.position,
        cp.name AS product_name,
        cp.slug AS product_slug,
        cp.sku_id AS product_sku,
        COALESCE(cv.price, cp.price) AS price,
        COALESCE(cv.sku, cp.sku_id) AS sku,
        COALESCE(cv.quantity, cp.available_quantity) AS available_quantity,
        COALESCE(
          (
            SELECT pvi.image
            FROM product_variant_images pvi
            WHERE pvi.product_variant_id = cv.id
              AND COALESCE(pvi.type, 'image') = 'image'
            ORDER BY pvi.position ASC
            LIMIT 1
          ),
          (
            SELECT pi.image
            FROM product_images pi
            WHERE pi.product_id = cp.id
              AND COALESCE(pi.type, 'image') = 'image'
            ORDER BY pi.position ASC
            LIMIT 1
          )
        ) AS image,
        -- "Red / 20g", the same words the variant is picked by in the CMS
        (
          SELECT STRING_AGG(pov.value, ' / ' ORDER BY po.position ASC)
          FROM variant_option_values vov
          JOIN product_option_values pov ON pov.id = vov.option_value_id
          JOIN product_options po ON po.id = pov.option_id
          WHERE vov.variant_id = cv.id
        ) AS variant_label
       FROM product_bundle_items b
       JOIN products cp ON cp.id = b.child_product_id
       LEFT JOIN product_variants cv ON cv.id = b.child_variant_id
       WHERE b.parent_product_id = $1
       ORDER BY b.position ASC, b.id ASC
      `,
      [productId],
    );

    product.bundle_items = bundleResult.rows.map((row: any) => ({
      product_id: row.product_id,
      variant_id: row.variant_id,
      quantity: row.quantity,
      name: row.product_name,
      slug: row.product_slug,
      sku: row.sku,
      variant_label: row.variant_label,
      price: row.price?.toString() ?? null,
      available_quantity: row.available_quantity,
      image: row.image,
    }));

    product.variants = variants;
    product.options = options;
    //this opration will only happen if calling by product.id not by slug mainly for the cms call
    if(isNumber(productIdSlug)) {
      const { rows } = await pool.query(`
            SELECT EXISTS (
              SELECT
                1
              FROM order_items
              WHERE variant_info->>'product_id' = $1 OR product_info->>'id' = $1
            )
        `, [productIdSlug]);

        product.isAlreadyOrdered = rows[0].exists;
    }
    
    productsResToReturn = product;
  });

  return productsResToReturn;
};

// batch fetch variants for many products at once (used by the product list when ?variants=true)
export const getProductsVariants = async (productIds: number[]) => {
  const variantsByProduct: Record<number, any[]> = {};

  if (productIds.length === 0) return variantsByProduct;

  const { rows } = await pool.query(
    `
       SELECT 
        pv.product_id,
        pv.id,
        pv.sku,
        pv.price,
        pv.compare_at_price,
        pv.quantity,
        pv.available,
        pov.value as option_value,
        po.name as option_name,
        po.position as option_position,
        COALESCE(JSON_AGG(
          JSON_BUILD_OBJECT(
            'image', pvi.image,
            'alt_tag', pvi.alt_tag,
            'position', pvi.position,
            'type', COALESCE(pvi.type, 'image')
          )
          ORDER BY pvi.position ASC
        ) FILTER (WHERE pvi.image IS NOT NULL), '[]'::json) AS vareient_images
        FROM product_variants pv
        LEFT JOIN variant_option_values vov ON pv.id = vov.variant_id
        LEFT JOIN product_option_values pov ON vov.option_value_id = pov.id
        LEFT JOIN product_options po ON pov.option_id = po.id

        LEFT JOIN product_variant_images pvi ON pvi.product_variant_id = vov.variant_id

        WHERE pv.product_id = ANY($1::int[])

        GROUP BY pv.id, pov.id, po.id

        ORDER BY pv.product_id, pv.id, po.position
      `,
    [productIds],
  );

  const variantsMap = new Map<number, any>();

  rows.forEach((row) => {
    if (!variantsMap.has(row.id)) {
      const variant = {
        id: row.id,
        sku: row.sku,
        price: row.price.toString(),
        compareAtPrice: row.compare_at_price
          ? row.compare_at_price.toString()
          : "",
        quantity: row.quantity.toString(),
        available: row.available,
        combination: [] as string[],
        images: row.vareient_images ?? [],
      };

      variantsMap.set(row.id, variant);

      if (!variantsByProduct[row.product_id]) {
        variantsByProduct[row.product_id] = [];
      }
      variantsByProduct[row.product_id].push(variant);
    }

    if (row.option_value) {
      variantsMap.get(row.id).combination.push(row.option_value);
    }

    if (row.vareient_images) {
      variantsMap.get(row.id).images = row.vareient_images;
    }
  });

  return variantsByProduct;
};
