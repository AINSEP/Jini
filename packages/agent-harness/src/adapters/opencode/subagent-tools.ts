interface Declaration {
  name?: string;
  function?: { name: string };
  functionDeclarations?: Declaration[];
}

/** Narrow only the declarations present in this request. The execution hook checks calls separately. */
export function filterSubagentTools(body: Buffer<ArrayBuffer>, allowed: ReadonlySet<string>): Buffer<ArrayBuffer> {
  const request = JSON.parse(body.toString()) as { tools?: Declaration[]; tool_choice?: unknown; toolConfig?: unknown };
  if (!request.tools?.length) return body;
  const keep = (tool: Declaration) => allowed.has(tool.function?.name ?? tool.name ?? '');
  request.tools = request.tools.filter(tool => {
    if (!tool.functionDeclarations) return keep(tool);
    tool.functionDeclarations = tool.functionDeclarations.filter(keep);
    return tool.functionDeclarations.length > 0;
  });
  if (!request.tools.length) {
    delete request.tools;
    delete request.tool_choice;
    delete request.toolConfig;
  }
  return Buffer.from(JSON.stringify(request));
}
