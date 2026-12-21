export function createToolApproval(ask) {
  return {
    async approve(server, tool, args) {
      const recipeRead = server === "anylist" && (
        (tool === "recipes" && ["list", "get"].includes(args.action)) ||
        (tool === "recipe_collections" && args.action === "list")
      );
      const priceRead = server === "grocery" && [
        "search_nearby_kroger_stores",
        "search_kroger_products",
        "search_aldi_products",
        "compare_basket",
      ].includes(tool);
      if (recipeRead || priceRead) return true;
      const answer = await ask({
        kind: "tool", title: `Run ${server}: ${tool}?`,
        details: JSON.stringify(args, null, 2),
      });
      return answer.approved === true;
    },
  };
}
