export const A2UI_STANDARD_CATALOG_ID = "basic-chat-catalog-v0.1";

export type BoundValue =
  | {
      literalString?: string;
      literalNumber?: number;
      literalBoolean?: boolean;
      literalArray?: unknown[];
      path?: string;
    }
  | string
  | number
  | boolean
  | null
  | undefined;

export type A2UIComponentDefinition = {
  id: string;
  component: Record<string, Record<string, unknown>>;
};

export type A2UIMessage =
  | {
      surfaceUpdate: {
        surfaceId: string;
        components: A2UIComponentDefinition[];
      };
    }
  | {
      dataModelUpdate: {
        surfaceId: string;
        path?: string;
        contents: unknown;
      };
    }
  | {
      beginRendering: {
        surfaceId: string;
        root: string;
        catalogId?: string;
      };
    }
  | {
      deleteSurface: {
        surfaceId: string;
      };
    };

export type A2UISurfaceEnvelope = {
  surfaceId: string;
  messageId: string;
  summary?: string;
  messages: A2UIMessage[];
};

export type A2UIAction = {
  name: string;
  payload?: unknown;
};
