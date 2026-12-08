import { productCutout } from "@/server/cutout-view";
import { sessionRoute } from "@/server/guarded";

// What the product page's cut-out panel polls while a cut-out is queued or
// running: the same view the page's props are made from. A GET Route Handler
// (not a Server Action) for the reason the generation poll is one: Server
// Actions from one client run one at a time. Never cached. A product with no
// photo, an unknown one and another studio's all answer the same 404.
export const GET = sessionRoute(
  async (
    maker,
    _request: Request,
    { params }: { params: Promise<{ id: string }> },
  ) => {
    const { id } = await params;
    const view = await productCutout(maker, id);
    const headers = { "Cache-Control": "no-store" };
    if (!view) {
      return Response.json(
        { error: "That product no longer exists." },
        { status: 404, headers },
      );
    }
    return Response.json(view, { headers });
  },
);
