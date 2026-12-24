import { Product } from "@/domain/product";

// The version of the product a project follows: its own copy, else the product
// as it is now.
export const followedProduct = (
  loaded: {
    product: Product | null;
    version: { snapshot: unknown } | null;
  } | null,
): Product | null =>
  Product.safeParse(loaded?.version?.snapshot).data ?? loaded?.product ?? null;
