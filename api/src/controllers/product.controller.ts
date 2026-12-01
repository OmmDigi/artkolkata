import { DatabaseError, PoolClient } from "pg";
import { pool } from "..";
import asyncErrorHandler from "../middleware/asyncErrorHandler";
import { doValidate } from "../utils/doValidate";
import { httpResponse } from "../utils/httpResponse";
import {
  CACHE_TAGS,
  invalidateCache,
} from "../services/cache.service";
import {
  VAddCategory,
  VAddNewRecipent,
  VAddProducts,
  VAddProductTag,
  VAddReview,
  VAddSubCategory,
  VCopyProduct,
  VDeleteReview,
  VUpdateCategory,
  VUpdateProducts,
  VUpdateProductTag,
  VUpdateRecipent,
  VUpdateReviewStatus,
  VUpdateSubCategory,
} from "../validator/product.validator";
import { ErrorHandler } from "../utils/ErrorHandler";
import { parsePagination } from "../utils/parsePagination";
import { doTransition } from "../utils/doTransition";
import { generatePlaceholders } from "../utils/generatePlaceholders";
import {
  getProductsVariants,
  getSingleProduct,
} from "../services/product.service";
import {
  buildProductFilter,
  buildProductSort,
  MAX_PRICE_EXPR,
  MIN_PRICE_EXPR,
  TAG_DETAILS_EXPR,
  PRODUCT_PRICE_JOIN,
} from "../services/productFilter.service";
import { getProductFilters } from "../services/productFacet.service";
// import { isNumber } from "../utils/isNumber";
import { CustomRequest } from "../types";
import {
  PRODUCT_STATUS_PUBLIC,
  REVIEW_STATUS_APPROVED,
  // TOP_REVIEW_LIMIT,
  // TOP_REVIEW_MAX_LIMIT,
  TOP_REVIEW_MIN_STARS,
} from "../constant";
import { checkPermission } from "../utils/checkPermissions";
import { runEditorParser } from "../utils/runEditorParser";

// category tool
export const createNewCategory = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VAddCategory, req.body ?? {});

  try {
    await pool.query(
      "INSERT INTO categories (name, slug, image, alt_tag, position, is_visible) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        value.name,
        value.slug,
        value.image,
        value.alt_tag ?? null,
        value.position ?? 0,
        value.is_visible ?? true,
      ],
    );

    await invalidateCache(CACHE_TAGS.CATEGORIES);
    httpResponse(res, 201, "New category successfully created");
  } catch (error) {
    const err = error as DatabaseError;
    if (err.code === "23505" && err.detail?.includes("slug")) {
      throw new ErrorHandler(
        400,
        `"${value.slug}" This slug is already in use. Please choose a different one`,
      );
    }
    throw new ErrorHandler(400, err.message);
  }
});

export const getCategoryList = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    const { TO_STRING } = parsePagination(req);

    let filter = "WHERE 1=1";
    let placeholdernum = 1;
    const filterValues: any[] = [];

    // only admin can see the private (hidden) categories, everyone else gets the public one
    if (!checkPermission(req.token_info?.permissions ?? null, ["1-3"])) {
      filter += " AND c.is_visible = TRUE";
    }

    if (req.query.search) {
      filter += ` AND c.name ILIKE '%' || $${placeholdernum++} || '%'`;
      filterValues.push(req.query.search);
    }

    const { rows } = await pool.query(
      `
    SELECT
      c.*,
      COALESCE(JSON_AGG(sc) FILTER (WHERE sc.id IS NOT NULL), '[]'::json) AS sub_categories
    FROM categories c

    LEFT JOIN sub_categories sc
    ON sc.category_id = c.id

    ${filter}

    GROUP BY c.id

    ORDER BY c.position ASC, c.id DESC ${TO_STRING}
    `,
      filterValues,
    );

    httpResponse(res, 200, "Category list", rows);
  },
);

export const updateCateogry = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VUpdateCategory, req.body ?? {});

  try {
    await pool.query(
      "UPDATE categories SET name = $1, slug = $2, image = $3, alt_tag = $4, position = $5, is_visible = $6 WHERE id = $7",
      [
        value.name,
        value.slug,
        value.image,
        value.alt_tag ?? null,
        value.position ?? 0,
        value.is_visible ?? true,
        value.id,
      ],
    );

    await invalidateCache(CACHE_TAGS.CATEGORIES);
    httpResponse(res, 200, "Category successfully updated");
  } catch (error) {
    const err = error as DatabaseError;

    if (err.code === "23505" && err.detail?.includes("slug")) {
      throw new ErrorHandler(
        400,
        `"${value.slug}" This slug is already in use. Please choose a different one.`,
      );
    }

    throw new ErrorHandler(400, err.message);
  }
});

export const getSingleCategory = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    let filter = "";
    let placeholdernum = 1;
    const filterValues: any[] = [];

    if (req.params.id) {
      if (filter === "") {
        filter = `WHERE c.id = $${placeholdernum++}`;
      } else {
        filter += ` AND c.id = $${placeholdernum++}`;
      }

      filterValues.push(req.params.id.toString());
    }

    if (req.query.slug) {
      if (filter === "") {
        filter = `WHERE c.slug = $${placeholdernum++}`;
      } else {
        filter += ` AND c.slug = $${placeholdernum++}`;
      }

      filterValues.push(req.query.slug);
    }

    // a private category can only be fetched by the admin
    if (!checkPermission(req.token_info?.permissions ?? null, ["1-3"])) {
      if (filter === "") {
        filter = `WHERE c.is_visible = TRUE`;
      } else {
        filter += ` AND c.is_visible = TRUE`;
      }
    }

    const { rows } = await pool.query(
      `
    SELECT
     c.*
    FROM categories c
    ${filter}
  `,
      filterValues,
    );

    return httpResponse(res, 200, "Single category", rows[0]);
  },
);

export const deleteSingleCategory = asyncErrorHandler(async (req, res) => {
  await pool.query("DELETE FROM categories WHERE id = $1", [req.params.id]);
  await invalidateCache(CACHE_TAGS.CATEGORIES, CACHE_TAGS.SUB_CATEGORIES, CACHE_TAGS.PRODUCTS);
  httpResponse(res, 200, "Category successfully removed");
});

//recipient
export const addNewRecipient = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VAddNewRecipent, req.body ?? {});
  await pool.query(
    "INSERT INTO recipient (tag_name, image, alt_tag, status) VALUES ($1, $2, $3, $4)",
    [value.tag_name, value.image, value.alt_tag ?? null, value.status],
  );
  await invalidateCache(CACHE_TAGS.RECIPIENTS);
  httpResponse(res, 201, "New Item Successfully Created");
});

export const getRecipientList = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    let filter = "WHERE 1=1";
    // let placeholder = 1;
    // const filterValues : string[] = [];

    if (!checkPermission(req.token_info?.permissions ?? null, ["1-7"])) {
      filter += ` AND r.status = 1`;
    }

    const { rows } = await pool.query(
      `
    SELECT 
      r.*
    FROM recipient r

    ${filter}

    ORDER BY r.id DESC
    `,
    );

    httpResponse(res, 200, "Recipient list", rows);
  },
);

export const getSingleRecipientList = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    const id = req.params.id as string;

    let filter = "WHERE id = $1";
    // let placeholder = 2;
    const filterValues: string[] = [id];

    if (!checkPermission(req.token_info?.permissions ?? null, ["1-7"])) {
      filter += ` AND r.status = 1`;
    }

    const { rows, rowCount } = await pool.query(
      `
    SELECT 
      r.*
    FROM recipient r
    ${filter}
    `,
      filterValues,
    );

    if (rowCount == 0) throw new ErrorHandler(404, "Item not found");

    httpResponse(res, 200, "Recipient list", rows[0]);
  },
);

export const updateRecipient = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VUpdateRecipent, req.body ?? {});
  await pool.query(
    "UPDATE recipient SET tag_name = $1, image = $2, alt_tag = $3, status = $4 WHERE id = $5",
    [
      value.tag_name,
      value.image,
      value.alt_tag ?? null,
      value.status,
      value.id,
    ],
  );

  await invalidateCache(CACHE_TAGS.RECIPIENTS);
  httpResponse(res, 200, "Item successfully updated");
});

export const deleteRecipient = asyncErrorHandler(async (req, res) => {
  await pool.query("DELETE FROM recipient WHERE id = $1", [req.params.id]);
  await invalidateCache(CACHE_TAGS.RECIPIENTS);
  httpResponse(res, 200, "Item successfully removed");
});

// products
export const getProductList = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    if (req.query.product_id) {
      const singleProduct = await getSingleProduct(
        parseInt(req.query.product_id.toString()),
        req.token_info?.role ?? "User",
      );
      httpResponse(res, 200, "Single Product", [singleProduct]);
      return;
    }

    const { TO_STRING } = parsePagination(req);

    const { where, values } = buildProductFilter(req);

    const orderBy = buildProductSort(req);

    const { rows } = await pool.query(
      `
    SELECT 
     p.id,
     p.sku_id,
     p.name,
     p.category_id,
     p.price,
     p.compare_at_price,
     p.status,
     p.slug,
     p.position,
     p.tags,
     ${TAG_DETAILS_EXPR} AS tag_details,
     c.slug AS category_slug,
     c.name AS category_name,
     TO_CHAR(p.updated_at, 'DD Mon YYYY') AS updated_at,
     ${MIN_PRICE_EXPR} AS min_price,
     ${MAX_PRICE_EXPR} AS max_price,
     COALESCE(JSON_AGG(pi ORDER BY pi.position ASC) FILTER (WHERE pi.id IS NOT NULL), '[]'::json) as images,
     COALESCE(AVG(r.stars), 0.0) AS rating,
     COUNT(DISTINCT r.id) AS total_ratings
    FROM products p

    LEFT JOIN product_images pi
    ON pi.product_id = p.id

    LEFT JOIN categories c
    ON c.id = p.category_id

    LEFT JOIN sub_categories sc
    ON sc.id = p.sub_category_id

    LEFT JOIN reviews r
    ON r.product_id = p.id AND r.status = ${REVIEW_STATUS_APPROVED}

    ${PRODUCT_PRICE_JOIN}

    ${where}

    GROUP BY p.id, c.id, vp.min_price, vp.max_price

    ${orderBy}

    ${TO_STRING}
  `,
      values,
    );

    if (req.query.variants === "true") {
      const variantsByProduct = await getProductsVariants(
        rows.map((row) => row.id),
      );

      rows.forEach((row) => {
        row.variants = variantsByProduct[row.id] ?? [];
      });
    }

    httpResponse(res, 200, "Product List", rows);
  },
);

// returns every filter the website can show for the products matching the current query
export const getProductFilterList = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    const filters = await getProductFilters(req);
    httpResponse(res, 200, "Product Filters", filters);
  },
);

// product tags
//
// The tag text is the key inside products.tags and the value the website
// filters on, so a tag the admin invents has to land in both places: the
// product row it was created for, and the product_tags catalogue every other
// product picks from.
const syncProductTags = async (client: PoolClient, tags: string[]) => {
  const names = [
    ...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag !== "")),
  ];

  if (names.length === 0) return;

  await client.query(
    `INSERT INTO product_tags (name)
     SELECT * FROM UNNEST($1::text[])
     ON CONFLICT DO NOTHING`,
    [names],
  );
};

interface IBundleItemInput {
  product_id: number;
  variant_id?: number | null;
  quantity?: number;
}

/**
 * Replaces a combo's contents with the list the CMS sent.
 *
 * Wholesale replace rather than a diff, the same way options and images are
 * handled a few lines down: the form always posts the complete list, and a diff
 * would only add a way for the two to drift apart.
 *
 * Three things are refused here rather than at the database, because each one
 * needs an explanation the constraint cannot give:
 *
 *  - a child that does not exist, which usually means a product was deleted
 *    while the form was open;
 *  - a variant that belongs to a different product, which would put the wrong
 *    thing in the box and decrement the wrong stock;
 *  - a child that is itself a combo. Nesting is refused outright because only
 *    one level is ever expanded — by the packing slip, and by the stock
 *    decrease — so a nested combo would quietly ship and count as one item
 *    instead of the several it stands for.
 */
const syncBundleItems = async (
  client: PoolClient,
  parentProductId: number,
  items: IBundleItemInput[] = [],
) => {
  await client.query(
    "DELETE FROM product_bundle_items WHERE parent_product_id = $1",
    [parentProductId],
  );

  if (items.length === 0) return;

  // the same child listed twice is one line with the quantities added up, not
  // two rows the unique index would then reject
  const merged = new Map<string, IBundleItemInput & { quantity: number }>();

  for (const item of items) {
    if (item.product_id === parentProductId)
      throw new ErrorHandler(400, "A combo cannot contain itself");

    const variantId = item.variant_id ?? null;
    const key = `${item.product_id}:${variantId ?? 0}`;
    const quantity = item.quantity ?? 1;

    const existing = merged.get(key);
    if (existing) {
      existing.quantity += quantity;
      continue;
    }

    merged.set(key, { ...item, variant_id: variantId, quantity });
  }

  const rows = [...merged.values()];
  const childIds = [...new Set(rows.map((item) => item.product_id))];

  const { rows: childRows } = await client.query(
    `SELECT
      p.id,
      p.name,
      EXISTS (
        SELECT 1 FROM product_bundle_items b WHERE b.parent_product_id = p.id
      ) AS is_combo
     FROM products p
     WHERE p.id = ANY($1::int[])`,
    [childIds],
  );

  const childById = new Map<number, any>(
    childRows.map((row: any) => [row.id, row]),
  );

  for (const id of childIds) {
    const child = childById.get(id);
    if (!child)
      throw new ErrorHandler(
        400,
        `A product chosen for this combo no longer exists (id ${id})`,
      );

    if (child.is_combo)
      throw new ErrorHandler(
        400,
        `"${child.name}" is itself a combo, so it cannot be put inside another combo`,
      );
  }

  const variantIds = rows
    .map((item) => item.variant_id)
    .filter((id): id is number => typeof id === "number");

  if (variantIds.length !== 0) {
    const { rows: variantRows } = await client.query(
      "SELECT id, product_id FROM product_variants WHERE id = ANY($1::int[])",
      [variantIds],
    );

    const productIdByVariant = new Map<number, number>(
      variantRows.map((row: any) => [row.id, row.product_id]),
    );

    for (const item of rows) {
      if (item.variant_id == null) continue;

      const ownerProductId = productIdByVariant.get(item.variant_id);

      if (ownerProductId === undefined)
        throw new ErrorHandler(
          400,
          `A variant chosen for this combo no longer exists (id ${item.variant_id})`,
        );

      if (ownerProductId !== item.product_id)
        throw new ErrorHandler(
          400,
          `The chosen variant does not belong to "${
            childById.get(item.product_id)?.name ?? "the selected product"
          }"`,
        );
    }
  }

  const placeholder = generatePlaceholders(rows.length, 5);

  await client.query(
    `INSERT INTO product_bundle_items
      (parent_product_id, child_product_id, child_variant_id, quantity, position)
     VALUES ${placeholder}`,
    rows.flatMap((item, index) => [
      parentProductId,
      item.product_id,
      item.variant_id ?? null,
      item.quantity,
      index,
    ]),
  );
};

export const getProductTagList = asyncErrorHandler(async (_req, res) => {
  const { rows } = await pool.query(
    "SELECT id, name, bg_color, text_color FROM product_tags ORDER BY name ASC",
  );

  httpResponse(res, 200, "Product Tag List", rows);
});

export const addProductTag = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VAddProductTag, req.body ?? {});

  const { rows, rowCount } = await pool.query(
    `INSERT INTO product_tags (name, bg_color, text_color)
     VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING
     RETURNING id, name, bg_color, text_color`,
    [value.name, value.bg_color, value.text_color],
  );

  // the unique index is on LOWER(name), so a conflict means the tag already
  // exists under some casing. Hand that row back instead of failing: the CMS
  // only wants a tag it can select, and one already exists.
  if (rowCount === 0) {
    const { rows: existing } = await pool.query(
      `SELECT id, name, bg_color, text_color
       FROM product_tags WHERE LOWER(name) = LOWER($1)`,
      [value.name],
    );

    return httpResponse(res, 200, "Tag already exists", existing[0]);
  }

  await invalidateCache(CACHE_TAGS.PRODUCT_TAGS);
  httpResponse(res, 201, "New Tag Successfully Created", rows[0]);
});

// Renames a tag and sets its colours. The name is also the key inside
// products.tags and what the website filters on, so a rename rewrites that key
// on every product carrying the tag, in the same transaction.
export const updateProductTag = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VUpdateProductTag, {
    ...(req.body ?? {}),
    id: req.params.id,
  });

  let updated: unknown = null;

  await doTransition(async (client) => {
    const { rows: current } = await client.query(
      "SELECT name FROM product_tags WHERE id = $1 FOR UPDATE",
      [value.id],
    );

    if (current.length === 0) throw new ErrorHandler(404, "Tag not found");

    const oldName: string = current[0].name;

    // the unique index is on LOWER(name), so another tag with the same
    // spelling in any casing blocks the rename
    const { rowCount: clashes } = await client.query(
      "SELECT 1 FROM product_tags WHERE LOWER(name) = LOWER($1) AND id <> $2",
      [value.name, value.id],
    );

    if (clashes) {
      throw new ErrorHandler(409, `A tag named "${value.name}" already exists`);
    }

    const { rows } = await client.query(
      `UPDATE product_tags
       SET name = $1, bg_color = $2, text_color = $3
       WHERE id = $4
       RETURNING id, name, bg_color, text_color`,
      [value.name, value.bg_color, value.text_color, value.id],
    );

    updated = rows[0];

    if (oldName === value.name) return;

    // matched case insensitively, the same way the catalogue is, so a product
    // saved with "best seller" follows a rename of "Best Seller" too
    await client.query(
      `UPDATE products p
       SET tags = (
         SELECT jsonb_object_agg(
           CASE WHEN LOWER(e.key) = LOWER($1) THEN $2 ELSE e.key END,
           e.value
         )
         FROM jsonb_each(p.tags) AS e
       )
       WHERE EXISTS (
         SELECT 1 FROM jsonb_object_keys(p.tags) AS k(key)
         WHERE LOWER(k.key) = LOWER($1)
       )`,
      [oldName, value.name],
    );
  });

  // product responses carry the tag's name and colours (tag_details)
  await invalidateCache(CACHE_TAGS.PRODUCT_TAGS, CACHE_TAGS.PRODUCTS);
  httpResponse(res, 200, "Tag Updated", updated);
});

export const deleteProductTag = asyncErrorHandler(async (req, res) => {
  const id = req.params.id as string;

  await doTransition(async (client) => {
    const { rows, rowCount } = await client.query(
      "DELETE FROM product_tags WHERE id = $1 RETURNING name",
      [id],
    );

    if (rowCount === 0) throw new ErrorHandler(404, "Tag not found");

    // a deleted tag must stop being filterable, and the facets are built from
    // products.tags, so the key has to leave every product that carried it
    await client.query("UPDATE products SET tags = tags - $1 WHERE tags ? $1", [
      rows[0].name,
    ]);
  });

  await invalidateCache(CACHE_TAGS.PRODUCT_TAGS, CACHE_TAGS.PRODUCTS);
  httpResponse(res, 200, "Tag Successfully Deleted");
});

export const addNewProduct = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VAddProducts, req.body ?? {});

  // const html_description = editorJsonToHtml(value.description_json);
  const html_description = await runEditorParser(value.description_json);

  await doTransition(async (client) => {
    const { rowCount, rows } = await client.query(
      `INSERT INTO products
        (sku_id, name, description, description_json, category_id, price, compare_at_price, available_quantity, meta_title, meta_description, status, tags, slug, sub_category_id, product_for, position, weight_kg, length_cm, breadth_cm, height_cm)
       VALUES
        ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING id
      `,
      [
        value.sku_id,
        value.name,
        html_description,
        value.description_json,
        value.category_id,
        value.price,
        value.compare_at_price,
        value.available_quantity ?? 0,
        value.meta_title,
        value.meta_description,
        value.status,
        JSON.stringify(Object.fromEntries((value.tags ?? []).map((t: string) => [t, true]))),
        value.slug,
        value.sub_category_id ?? null,
        value.product_for,
        value.position ?? 0,
        value.weight_kg,
        value.length_cm,
        value.breadth_cm,
        value.height_cm,
      ],
    );
    if (rowCount == 0) throw new ErrorHandler(400, "Unable to add product");

    const productId = rows[0].id;

    await syncProductTags(client, value.tags ?? []);

    // the other products that go in the box when this one is a combo
    await syncBundleItems(client, productId, value.bundle_items ?? []);

    // 2. insert multiple images/videos of the inserted product
    const imagePlaceholder = generatePlaceholders(value.images.length, 5);
    await client.query(
      `INSERT INTO product_images (image, alt_tag, product_id, position, type) VALUES ${imagePlaceholder}`,
      value.images.flatMap((image: any) => [
        image.image,
        image.alt_tag,
        productId,
        image.position,
        image.type ?? "image",
      ]),
    );

    // 3. Insert options and their values
    const optionMap = new Map<string, number>(); // Map option name to id
    const valueMap = new Map<string, number>(); // Map "optionName:value" to value id

    const { options, variants } = value;

    // console.log(options)
    // console.log(variants)
    // console.log(options[0].values)

    if (options && variants) {
      for (let i = 0; i < options.length; i++) {
        const option = options[i];

        // Insert option
        const optionResult = await client.query(
          "INSERT INTO product_options (product_id, name, position) VALUES ($1, $2, $3) RETURNING id",
          [productId, option.name, i],
        );
        const optionId = optionResult.rows[0].id;
        optionMap.set(option.name, optionId);

        // Insert option values
        for (let j = 0; j < option.values.length; j++) {
          const value = option.values[j];
          const valueResult = await client.query(
            "INSERT INTO product_option_values (option_id, value, position) VALUES ($1, $2, $3) RETURNING id",
            [optionId, value.value, j],
          );
          const valueId = valueResult.rows[0].id;
          valueMap.set(`${option.name}:${value.value}`, valueId);
        }
      }

      // 4. Insert variants
      for (const variant of variants) {
        let variantId : null | number = null;
        try {
          const variantResult = await client.query(
          `INSERT INTO product_variants 
                (product_id, sku, price, compare_at_price, quantity, available) 
                VALUES ($1, $2, $3, $4, $5, $6) 
                RETURNING id`,
          [
            productId,
            variant.sku || null,
            parseFloat(variant.price),
            variant.compareAtPrice ? parseFloat(variant.compareAtPrice) : null,
            parseInt(variant.quantity),
            variant.available,
          ],
        );
         variantId = variantResult.rows[0].id;
        } catch (error) {
          const dbError = error as DatabaseError;
          // sku has a unique index (unique_product_variant_sku), so a duplicate
          // sku from any product lands here
          if (dbError.code === "23505" && dbError.constraint === "unique_product_variant_sku") {
            throw new ErrorHandler(
              400,
              `SKU "${variant.sku}" is already used by another product variant. Please enter a unique SKU.`,
            );
          }
          throw error;
        }

        // Add varient images/videos
        if (variant.images?.length) {
          const variantPlaceholder = generatePlaceholders(
            variant.images.length,
            5,
          );
          await client.query(
            `INSERT INTO product_variant_images (product_variant_id, image, alt_tag, position, type) VALUES ${variantPlaceholder}`,
            variant.images.flatMap((image: any, index: number) => [
              variantId,
              image.image,
              image.alt_tag,
              image.position ?? index,
              image.type ?? "image",
            ]),
          );
        }

        // Link variant to option values
        for (let i = 0; i < variant.combination.length; i++) {
          const optionName = options[i].name;
          const valueName = variant.combination[i];
          const valueId = valueMap.get(`${optionName}:${valueName}`);

          if (valueId) {
            await client.query(
              "INSERT INTO variant_option_values (variant_id, option_value_id) VALUES ($1, $2)",
              [variantId, valueId],
            );
          }
        }
      }
    }
  });

  await invalidateCache(CACHE_TAGS.PRODUCTS, CACHE_TAGS.PRODUCT_TAGS);
  httpResponse(res, 201, "New Product Successfully Added");
});

export const updateProduct = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VUpdateProducts, req.body ?? {});

  const productId = value.id;

  const html_description = await runEditorParser(value.description_json);

  await doTransition(async (client) => {
    const { rowCount } = await client.query(
      `
      UPDATE products
      SET
        sku_id = $1,
        name = $2,
        description = $3,
        category_id = $4,
        price = $5,
        compare_at_price = $6,
        available_quantity = $7,
        meta_title = $8,
        meta_description = $9,
        status = $10,
        tags = $11,
        updated_at = NOW(),
        slug = $12,
        sub_category_id = $13,
        product_for = $14,
        description_json = $15,
        position = $16,
        weight_kg = $17,
        length_cm = $18,
        breadth_cm = $19,
        height_cm = $20
      WHERE id = $21
      `,
      [
        value.sku_id,
        value.name,
        html_description,
        value.category_id,
        value.price,
        value.compare_at_price,
        value.available_quantity ?? 0,
        value.meta_title,
        value.meta_description,
        value.status,
        JSON.stringify(Object.fromEntries((value.tags ?? []).map((t: string) => [t, true]))),
        value.slug,
        value.sub_category_id ?? null,
        value.product_for,
        value.description_json,
        value.position ?? 0,
        value.weight_kg,
        value.length_cm,
        value.breadth_cm,
        value.height_cm,
        productId,
      ],
    );

    if (rowCount == 0) throw new ErrorHandler(400, "Unable to update product");

    await syncProductTags(client, value.tags ?? []);

    await syncBundleItems(client, productId, value.bundle_items ?? []);

    // 1. Delete existing variants and options and product_images
    // await client.query("DELETE FROM product_variants WHERE product_id = $1", [
    //   productId,
    // ]);
    await client.query("DELETE FROM product_options WHERE product_id = $1", [
      productId,
    ]);
    await client.query("DELETE FROM product_images WHERE product_id = $1", [
      productId,
    ]);

    // 2. insert multiple images/videos of the inserted product
    const imagePlaceholder = generatePlaceholders(value.images.length, 5);
    await client.query(
      `INSERT INTO product_images (image, alt_tag, product_id, position, type) VALUES ${imagePlaceholder}`,
      value.images.flatMap((image: any) => [
        image.image,
        image.alt_tag,
        productId,
        image.position ?? 0,
        image.type ?? "image",
      ]),
    );

    // 3. Insert options and their values
    const optionMap = new Map<string, number>(); // Map option name to id
    const valueMap = new Map<string, number>(); // Map "optionName:value" to value id

    const { options, variants } = value;

    if (options && variants) {
      for (let i = 0; i < options.length; i++) {
        const option = options[i];

        // Insert option
        const optionResult = await client.query(
          "INSERT INTO product_options (product_id, name, position) VALUES ($1, $2, $3) RETURNING id",
          [productId, option.name, i],
        );
        const optionId = optionResult.rows[0].id;
        optionMap.set(option.name, optionId);

        // Insert option values
        for (let j = 0; j < option.values.length; j++) {
          const value = option.values[j];
          const valueResult = await client.query(
            "INSERT INTO product_option_values (option_id, value, position) VALUES ($1, $2, $3) RETURNING id",
            [optionId, value.value, j],
          );
          const valueId = valueResult.rows[0].id;
          valueMap.set(`${option.name}:${value.value}`, valueId);
        }
      }

      // 4. Insert variants
      let deleteVerientPlaceholder = "";
      let varientIds: number[] = [];
      let varientPlaceholderNum = 2;
      for (const variant of variants) {
        if (deleteVerientPlaceholder == "") {
          deleteVerientPlaceholder += `$${varientPlaceholderNum++}`;
        } else {
          deleteVerientPlaceholder += `,$${varientPlaceholderNum++}`;
        }

        let variantId = variant.id;

        // check user add a new varient or not if yes insert it else update the varient info via id
        try {
          if (variant.isNew) {
          const variantResult = await client.query(
            `INSERT INTO product_variants 
                (product_id, sku, price, compare_at_price, quantity, available) 
                VALUES ($1, $2, $3, $4, $5, $6) 
                RETURNING id`,
            [
              productId,
              variant.sku || null,
              parseFloat(variant.price),
              variant.compareAtPrice
                ? parseFloat(variant.compareAtPrice)
                : null,
              parseInt(variant.quantity),
              variant.available,
            ],
          );
          variantId = variantResult.rows[0].id;
          varientIds.push(variantResult.rows[0].id);
        } else {
          await client.query(
            `
            UPDATE product_variants 
                  SET product_id = $1, sku = $2, price = $3, compare_at_price = $4, quantity = $5, available = $6
            WHERE id = $7
            `,
            [
              productId,
              variant.sku || null,
              parseFloat(variant.price),
              variant.compareAtPrice
                ? parseFloat(variant.compareAtPrice)
                : null,
              parseInt(variant.quantity),
              variant.available,
              variantId,
            ],
          );
          varientIds.push(variantId);
        }
        } catch (error) {
          const dbError = error as DatabaseError;
          // sku has a unique index (unique_product_variant_sku), so a duplicate
          // sku from any product lands here
          if (dbError.code === "23505" && dbError.constraint === "unique_product_variant_sku") {
            throw new ErrorHandler(
              400,
              `SKU "${variant.sku}" is already used by another product variant. Please enter a unique SKU.`,
            );
          }
          throw error;
        }

        // Add varient images/videos
        // always wipe the old rows first, the client sends the full list it
        // wants to keep, so an empty list means every media was removed
        await client.query(
          "DELETE FROM product_variant_images WHERE product_variant_id = $1",
          [variantId],
        );

        if (variant.images?.length) {
          const variantPlaceholder = generatePlaceholders(
            variant.images.length,
            5,
          );
          await client.query(
            `INSERT INTO product_variant_images (product_variant_id, image, alt_tag, position, type) VALUES ${variantPlaceholder}`,
            variant.images.flatMap((image: any, index: number) => [
              variantId,
              image.image,
              image.alt_tag,
              image.position ?? index,
              image.type ?? "image",
            ]),
          );
        }

        // Link variant to option values
        for (let i = 0; i < variant.combination.length; i++) {
          const optionName = options[i].name;
          const valueName = variant.combination[i];
          const valueId = valueMap.get(`${optionName}:${valueName}`);

          if (valueId) {
            await client.query(
              "INSERT INTO variant_option_values (variant_id, option_value_id) VALUES ($1, $2)",
              [variantId, valueId],
            );
          }
        }
      }

      // remove the variant which is present in the database of that product but not in the client sent variants list
      await client.query(
        `DELETE FROM product_variants WHERE product_id = $1 AND id NOT IN (${deleteVerientPlaceholder})`,
        [productId, ...varientIds],
      );
    }
  });

  await invalidateCache(CACHE_TAGS.PRODUCTS, CACHE_TAGS.PRODUCT_TAGS);
  httpResponse(res, 200, "Product Successfully Updated");
});

export const deleteProduct = asyncErrorHandler(async (req, res) => {
  // A product sitting inside a combo is protected by an ON DELETE RESTRICT, so
  // this would fail anyway — but as a raw foreign key violation that says
  // nothing about which combo is holding it. Naming them lets the admin go and
  // empty those combos first.
  const { rows: combos } = await pool.query(
    `SELECT DISTINCT p.name
     FROM product_bundle_items b
     JOIN products p ON p.id = b.parent_product_id
     WHERE b.child_product_id = $1
     ORDER BY p.name
     LIMIT 5`,
    [req.params.id],
  );

  if (combos.length !== 0)
    throw new ErrorHandler(
      400,
      `This product is part of the combo ${combos
        .map((row: any) => `"${row.name}"`)
        .join(", ")}. Remove it from there before deleting it.`,
    );

  await pool.query("DELETE FROM products WHERE id = $1", [req.params.id]);
  await invalidateCache(CACHE_TAGS.PRODUCTS);
  httpResponse(res, 200, "Product successfully removed");
});

export const getSingleProductWithId = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    if (!req.params.product) {
      throw new ErrorHandler(400, "Product slug is required");
    }

    const singleProduct = await getSingleProduct(
      req.params.product,
      req.token_info?.role ?? "User",
    );
    httpResponse(res, 200, "Single Product", singleProduct);
  },
);

export const copyProduct = asyncErrorHandler(async (req, res) => {
  const value = doValidate<{ old_product_id: number }>(VCopyProduct, req.body);

  await doTransition(async (client) => {
    // 1️⃣ Copy product
    const { rowCount, rows } = await client.query(
      `
    INSERT INTO products (
      sku_id,
      name,
      description,
      description_json,
      category_id,
      price,
      compare_at_price,
      available_quantity,
      meta_title,
      meta_description,
      status,
      tags,
      slug,
      sub_category_id,
      product_for
    )
    SELECT
      sku_id || '-copy',
      name || ' (Copy)',
      description,
      description_json,
      category_id,
      price,
      compare_at_price,
      available_quantity,
      meta_title,
      meta_description,
      2,
      tags,
      slug || '-copy',
      sub_category_id,
      product_for
    FROM products
    WHERE id = $1
    RETURNING id
    `,
      [value.old_product_id],
    );

    if (rowCount === 0) throw new ErrorHandler(400, "Unable to copy product");

    const newProductId = rows[0].id;

    // 2️⃣ Copy product images
    await client.query(
      `
    INSERT INTO product_images (image, alt_tag, product_id, position, type)
    SELECT image, alt_tag, $2, position, type
    FROM product_images
    WHERE product_id = $1
    `,
      [value.old_product_id, newProductId],
    );

    // 3️⃣ Copy product options and store mapping
    const optionMap = new Map<number, number>();

    const oldOptions = await client.query(
      `SELECT id, name, position FROM product_options WHERE product_id = $1`,
      [value.old_product_id],
    );

    for (const option of oldOptions.rows) {
      const newOption = await client.query(
        `INSERT INTO product_options (product_id, name, position)
       VALUES ($1, $2, $3)
       RETURNING id`,
        [newProductId, option.name, option.position],
      );

      optionMap.set(option.id, newOption.rows[0].id);
    }

    // 4️⃣ Copy option values
    const valueMap = new Map<number, number>();

    const oldValues = await client.query(
      `SELECT id, option_id, value, position FROM product_option_values
     WHERE option_id = ANY($1::int[])`,
      [[...optionMap.keys()]],
    );

    for (const val of oldValues.rows) {
      const newValue = await client.query(
        `INSERT INTO product_option_values (option_id, value, position)
       VALUES ($1, $2, $3)
       RETURNING id`,
        [optionMap.get(val.option_id), val.value, val.position],
      );

      valueMap.set(val.id, newValue.rows[0].id);
    }

    // 5️⃣ Copy variants
    const variantMap = new Map<number, number>();

    const oldVariants = await client.query(
      `SELECT * FROM product_variants WHERE product_id = $1`,
      [value.old_product_id],
    );

    for (const variant of oldVariants.rows) {
      const newVariant = await client.query(
        `INSERT INTO product_variants
       (product_id, sku, price, compare_at_price, quantity, available)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
        [
          newProductId,
          variant.sku ? variant.sku + "-copy" : null,
          variant.price,
          variant.compare_at_price,
          variant.quantity,
          variant.available,
        ],
      );

      variantMap.set(variant.id, newVariant.rows[0].id);
    }

    // 6️⃣ Copy variant-option relationships
    const oldVariantLinks = await client.query(
      `SELECT variant_id, option_value_id
     FROM variant_option_values
     WHERE variant_id = ANY($1::int[])`,
      [[...variantMap.keys()]],
    );

    for (const link of oldVariantLinks.rows) {
      await client.query(
        `INSERT INTO variant_option_values (variant_id, option_value_id)
       VALUES ($1, $2)`,
        [variantMap.get(link.variant_id), valueMap.get(link.option_value_id)],
      );
    }

    // 7️⃣ Copy variant images
    const oldVariantImages = await client.query(
      `SELECT product_variant_id, image, alt_tag, position, type
     FROM product_variant_images
     WHERE product_variant_id = ANY($1::int[])`,
      [[...variantMap.keys()]],
    );

    for (const img of oldVariantImages.rows) {
      await client.query(
        `INSERT INTO product_variant_images
       (product_variant_id, image, alt_tag, position, type)
       VALUES ($1, $2, $3, $4, $5)`,
        [
          variantMap.get(img.product_variant_id),
          img.image,
          img.alt_tag,
          img.position,
          img.type ?? "image",
        ],
      );
    }

    // 8️⃣ Copy the combo contents, if it is one. The children are the same real
    // products the original pointed at, not copies of them — a duplicated combo
    // still ships the same things.
    await client.query(
      `INSERT INTO product_bundle_items
       (parent_product_id, child_product_id, child_variant_id, quantity, position)
     SELECT $2, child_product_id, child_variant_id, quantity, position
     FROM product_bundle_items
     WHERE parent_product_id = $1`,
      [value.old_product_id, newProductId],
    );
  });

  await invalidateCache(CACHE_TAGS.PRODUCTS);
  httpResponse(res, 201, "Product successfully copied and saved in private product list");
});

// sub category tool
export const createNewSubCategory = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VAddSubCategory, req.body ?? {});

  try {
    await pool.query(
      "INSERT INTO sub_categories (category_id, name, slug, image, alt_tag, position) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        value.category_id,
        value.name,
        value.slug,
        value.image,
        value.alt_tag ?? null,
        value.position ?? 0,
      ],
    );

    await invalidateCache(CACHE_TAGS.SUB_CATEGORIES);
    httpResponse(res, 201, "New sub category successfully created");
  } catch (error) {
    const err = error as DatabaseError;
    if (err.code === "23505" && err.detail?.includes("slug")) {
      throw new ErrorHandler(
        400,
        `"${value.slug}" This slug is already in use. Please choose a different one`,
      );
    }
    throw new ErrorHandler(400, err.message);
  }
});

export const getSubCategoryList = asyncErrorHandler(async (req, res) => {
  const { TO_STRING } = parsePagination(req);

  let filter = "";
  let placeholdernum = 1;
  const filterValues: any[] = [];

  if (req.query.search) {
    filter = `WHERE sc.name ILIKE '%' || $${placeholdernum++} || '%'`;
    filterValues.push(req.query.search);
  }

  const { rows } = await pool.query(
    `
    SELECT
      sc.*,
      c.name AS category
    FROM sub_categories sc

    LEFT JOIN categories c
    ON c.id = sc.category_id

    ${filter}

    ORDER BY sc.position ASC, sc.id DESC ${TO_STRING}
    `,
    filterValues,
  );

  httpResponse(res, 200, "Sub Category list", rows);
});

export const updateSubCateogry = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VUpdateSubCategory, req.body ?? {});

  try {
    await pool.query(
      "UPDATE sub_categories SET name = $1, slug = $2, image = $3, alt_tag = $4, category_id = $5, position = $6 WHERE id = $7",
      [
        value.name,
        value.slug,
        value.image,
        value.alt_tag ?? null,
        value.category_id,
        value.position ?? 0,
        value.id,
      ],
    );

    await invalidateCache(CACHE_TAGS.SUB_CATEGORIES);
    httpResponse(res, 200, "Category successfully updated");
  } catch (error) {
    const err = error as DatabaseError;

    if (err.code === "23505" && err.detail?.includes("slug")) {
      throw new ErrorHandler(
        400,
        `"${value.slug}" This slug is already in use. Please choose a different one.`,
      );
    }

    throw new ErrorHandler(400, err.message);
  }
});

export const getSingleSubCategory = asyncErrorHandler(async (req, res) => {
  let filter = "";
  let placeholdernum = 1;
  const filterValues: any[] = [];

  if (req.params.id) {
    if (filter === "") {
      filter = `WHERE sc.id = $${placeholdernum++}`;
    } else {
      filter += ` AND sc.id = $${placeholdernum++}`;
    }

    filterValues.push(req.params.id.toString());
  }

  if (req.query.slug) {
    if (filter === "") {
      filter = `WHERE sc.slug = $${placeholdernum++}`;
    } else {
      filter += ` AND sc.slug = $${placeholdernum++}`;
    }

    filterValues.push(req.query.slug);
  }

  const { rows } = await pool.query(
    `
    SELECT 
     sc.*
    FROM sub_categories sc
    ${filter}
  `,
    filterValues,
  );

  return httpResponse(res, 200, "Single category", rows[0]);
});

export const deleteSingleSubCategory = asyncErrorHandler(async (req, res) => {
  await pool.query("DELETE FROM sub_categories WHERE id = $1", [req.params.id]);
  await invalidateCache(CACHE_TAGS.SUB_CATEGORIES, CACHE_TAGS.PRODUCTS);
  httpResponse(res, 200, "Category successfully removed");
});

// review
export const createNewReview = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    const value = doValidate(VAddReview, req.body ?? {});

    const userId = req.token_info?.id;
    if (!userId) throw new ErrorHandler(401, "Unauthorize");

    await pool.query(
      "INSERT INTO reviews (user_id, stars, message, product_id, status) VALUES ($1, $2, $3, $4, 2)",
      [userId, value.stars, value.message ?? null, value.product_id],
    );

    await invalidateCache(CACHE_TAGS.REVIEWS);
    httpResponse(res, 201, "Review request successfully sent");
  },
);

export const getReviewList = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    const { TO_STRING } = parsePagination(req);

    let filter = `WHERE 1=1`;
    let placeholder = 1;
    const filterValues: any[] = [];

    if(!checkPermission(req.token_info?.permissions ?? null, ["1-6"])) {
      filter += ` AND r.status = $${placeholder++}`;
      filterValues.push(REVIEW_STATUS_APPROVED);
    }

    if (req.query.product_id) {
      filter += ` AND r.product_id = $${placeholder++}`;
      filterValues.push(req.query.product_id);
    }

    // ?stars=4 narrows the list to a single rating bucket. Anything outside
    // 1-5 is ignored rather than rejected, so a stale or empty value from the
    // storefront filter just falls back to "all ratings".
    const stars = parseInt((req.query.stars as string) ?? "", 10);
    if (!Number.isNaN(stars) && stars >= 1 && stars <= 5) {
      filter += ` AND r.stars = $${placeholder++}`;
      filterValues.push(stars);
    }

    const { rows } = await pool.query(
      `
     SELECT
      r.*,
      u.name AS user_name,
      p.name AS product_name,
      TO_CHAR(r.created_at, 'DD Mon YYYY') AS created_at
     FROM reviews r

     LEFT JOIN users u
     ON u.id = r.user_id

     LEFT JOIN products p
     ON p.id = r.product_id

     ${filter}
     
     ORDER BY r.id DESC

     ${TO_STRING}
    `,
      filterValues,
    );

    httpResponse(res, 200, "Review list", rows);
  },
);

// Latest approved reviews of 4 stars and above, used by the storefront to show
// social proof. Public: it never leaks pending reviews or private products.
export const getTopReviewList = asyncErrorHandler(async (req, res) => {
  const { TO_STRING } = parsePagination(req);

  const { rows } = await pool.query(
    `
     SELECT
      r.id,
      r.stars,
      r.message,
      r.user_id,
      u.name AS user_name,
      r.product_id,
      p.slug AS product_slug,
      p.name AS product_name,
      COALESCE(pi.images, '[]'::json) AS product_images,
      TO_CHAR(r.created_at, 'DD Mon YYYY') AS created_at
     FROM reviews r

     JOIN products p
     ON p.id = r.product_id AND p.status = $1

     LEFT JOIN users u
     ON u.id = r.user_id

     LEFT JOIN LATERAL (
       SELECT JSON_AGG(i ORDER BY i.position ASC) AS images
       FROM product_images i
       WHERE i.product_id = p.id
     ) pi ON true

     WHERE r.status = $2 AND r.stars >= $3

     ORDER BY r.created_at DESC, r.id DESC

     ${TO_STRING}
    `,
    [
      PRODUCT_STATUS_PUBLIC,
      REVIEW_STATUS_APPROVED,
      TOP_REVIEW_MIN_STARS,
    ],
  );

  httpResponse(res, 200, "Top review list", rows);
});

// Rating breakdown for a product, or for the whole shop when no product_id is
// given: how many 5 star reviews, how many 4, and so on. One pass over the
// table with FILTER aggregates instead of six round trips.
export const getReviewAnalytics = asyncErrorHandler(
  async (req: CustomRequest, res) => {
    const isPrivileged = checkPermission(
      req.token_info?.permissions ?? null,
      ["1-6"],
    );

    let filter = `WHERE 1=1`;
    let placeholder = 1;
    const filterValues: any[] = [];

    // A shopper only ever counts approved reviews, so the numbers here match
    // the list they can actually read. A manager counts everything and gets
    // the approved/pending split alongside it.
    if (!isPrivileged) {
      filter += ` AND r.status = $${placeholder++}`;
      filterValues.push(REVIEW_STATUS_APPROVED);
    }

    if (req.query.product_id) {
      const productId = parseInt(req.query.product_id as string, 10);
      if (Number.isNaN(productId)) {
        throw new ErrorHandler(400, "product_id must be a number");
      }
      filter += ` AND r.product_id = $${placeholder++}`;
      filterValues.push(productId);
    }

    const approvedPlaceholder = placeholder++;
    filterValues.push(REVIEW_STATUS_APPROVED);

    const { rows } = await pool.query(
      `
     SELECT
      COUNT(*)::int AS total,
      COALESCE(ROUND(AVG(r.stars)::numeric, 2), 0) AS average,
      COUNT(*) FILTER (WHERE r.stars = 5)::int AS star_5,
      COUNT(*) FILTER (WHERE r.stars = 4)::int AS star_4,
      COUNT(*) FILTER (WHERE r.stars = 3)::int AS star_3,
      COUNT(*) FILTER (WHERE r.stars = 2)::int AS star_2,
      COUNT(*) FILTER (WHERE r.stars = 1)::int AS star_1,
      COUNT(*) FILTER (WHERE r.status = $${approvedPlaceholder})::int AS approved
     FROM reviews r

     ${filter}
    `,
      filterValues,
    );

    const row = rows[0];
    const total: number = row.total;

    // Percentages are what the star bars are drawn from, so they are rounded
    // here rather than in every client.
    const breakdown = [5, 4, 3, 2, 1].map((stars) => {
      const count: number = row[`star_${stars}`];
      return {
        stars,
        count,
        percentage: total === 0 ? 0 : Number(((count / total) * 100).toFixed(2)),
      };
    });

    const analytics: Record<string, any> = {
      total,
      // AVG comes back as a numeric string from pg
      average: Number(row.average),
      breakdown,
    };

    // Pending counts are staff-only: they describe reviews the storefront is
    // not allowed to know exist yet.
    if (isPrivileged) {
      analytics.approved = row.approved;
      analytics.pending = total - row.approved;
    }

    httpResponse(res, 200, "Review analytics", analytics);
  },
);

export const updateReviewStatus = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VUpdateReviewStatus, { ...req.params, ...req.body });

  const { rowCount } = await pool.query(
    "UPDATE reviews SET status = $1 WHERE id = $2",
    [value.status, value.id],
  );
  if (rowCount == 0)
    throw new ErrorHandler(500, "Unable to update review status");

  await invalidateCache(CACHE_TAGS.REVIEWS);
  httpResponse(res, 200, "Review status successfully updated");
});

export const deleteReview = asyncErrorHandler(async (req, res) => {
  const value = doValidate(VDeleteReview, req.params ?? {});

  const { rowCount } = await pool.query("DELETE reviews WHERE id = $1", [
    value.id,
  ]);
  if (rowCount == 0) throw new ErrorHandler(500, "Unable to delete review");

  await invalidateCache(CACHE_TAGS.REVIEWS);
  httpResponse(res, 200, "Review successfully removed");
});
