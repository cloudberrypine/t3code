import {
  isAngelScriptPath,
  usesAngelScript,
  angelScriptLineSemantics,
  colorAngelScriptTokens,
  angelScriptColors,
  type AngelScriptSemanticToken,
} from "@t3tools/shared/angelscript";
import { useAngelScript, type AngelScriptWorkspace } from "../../lib/useAngelScript";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ComponentType } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Platform,
  RefreshControl,
  ScrollView,
  Text as NativeText,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/AppText";
import { LoadingStrip } from "../../components/LoadingStrip";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import {
  type NativeReviewDiffViewProps,
  resolveNativeReviewDiffView,
} from "../diffs/nativeReviewDiffSurface";
import { createNativeReviewDiffTheme } from "../review/nativeReviewDiffAdapter";
import { REVIEW_MONO_FONT_FAMILY, renderVisibleWhitespace } from "../review/reviewDiffRendering";
import type { ReviewHighlightedToken } from "../review/shikiReviewHighlighter";
import { cn } from "../../lib/cn";
import type { ResolvedMobileCodeSurface } from "../../lib/appearancePreferences";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  buildNativeSourceTokens,
  buildNativeSourceRows,
  NATIVE_SOURCE_CONTENT_WIDTH,
  nativeSourceRowId,
} from "./nativeSourceFileAdapter";
import { SourceText } from "@t3tools/mobile-source-text";

import type { ThreadId } from "@t3tools/contracts";
import {
  expandedColumnToOffset,
  lineNavigationTargets,
  offsetToExpandedColumn,
  splitTokensAtRanges,
  type LineRange,
} from "../code-navigation/sourceColumns";
import {
  useSourceCodeNavigation,
  type SymbolHighlight,
} from "../code-navigation/useSourceCodeNavigation";
import { boundedSelectableSourceTokens, prepareSourceFileDocument } from "./source-file-document";
import { sourceHighlightAtom } from "./sourceHighlightingState";

interface SourceFileSurfaceProps {
  readonly workspace?: AngelScriptWorkspace;
  /** Enables line comments; go to definition only needs the workspace. */
  readonly threadId?: ThreadId | null;
  readonly contents: string;
  readonly path: string;
  /** The enclosing sheet or card already reserves its own chrome and safe area. */
  readonly embedded?: boolean;
  readonly initialLine?: number | null;
  /** Override when a fixed notice already reserves the native header. */
  readonly headerInsetTop?: number;
  /** Keep the entire document in one native text-selection scope. */
  readonly selectable?: boolean;
  /** Enables native pull-to-refresh on the source surface. */
  readonly onRefresh?: () => Promise<void> | void;
}

type SourceHighlightStatus = "highlighting" | "ready" | "error";

const HighlightedSourceLine = memo(function HighlightedSourceLine(props: {
  readonly codeSurface: ResolvedMobileCodeSurface;
  readonly index: number;
  readonly line: string;
  readonly tokens: ReadonlyArray<ReviewHighlightedToken> | null;
  readonly highlighted: boolean;
  readonly wordBreak: boolean;
  readonly awaitBackground?: string | undefined;
  /** Followable symbols on this line; long-pressing one calls onLongPressSymbol. */
  readonly symbols?: ReadonlyArray<LineRange> | undefined;
  readonly symbolHighlight?: LineRange | null;
  readonly symbolHighlightColor?: string;
  readonly onLongPressSymbol?: ((index: number, offset: number) => void) | undefined;
  readonly onLongPressLineNumber?: ((index: number) => void) | undefined;
}) {
  const { index, onLongPressSymbol } = props;
  return (
    <View
      className={cn("flex-row", props.highlighted && "bg-primary/10")}
      style={{ minHeight: props.codeSurface.rowHeight, backgroundColor: props.awaitBackground }}
    >
      <NativeText
        onLongPress={
          props.onLongPressLineNumber ? () => props.onLongPressLineNumber?.(index) : undefined
        }
        className="select-none pr-3 text-right text-foreground-tertiary"
        style={{
          width: props.codeSurface.gutterWidth,
          fontFamily: REVIEW_MONO_FONT_FAMILY,
          fontSize: props.codeSurface.lineNumberFontSize,
          lineHeight: props.codeSurface.rowHeight,
        }}
      >
        {props.index + 1}
      </NativeText>
      <NativeText
        selectable
        selectionColorClassName={Platform.OS === "android" ? "accent-focus/32" : undefined}
        numberOfLines={props.wordBreak ? undefined : 1}
        className="flex-1 font-normal text-foreground"
        style={{
          fontFamily: REVIEW_MONO_FONT_FAMILY,
          fontSize: props.codeSurface.fontSize,
          lineHeight: props.codeSurface.rowHeight,
          minWidth: props.wordBreak ? undefined : 320,
        }}
      >
        {props.symbols && onLongPressSymbol
          ? splitTokensAtRanges(
              props.tokens && props.tokens.length > 0
                ? props.tokens
                : [{ content: props.line, color: null, fontStyle: null }],
              props.symbols,
            ).map(({ token, start, range }) => {
              const fontWeight =
                token.fontStyle !== null && (token.fontStyle & 2) === 2 ? "700" : "400";
              const fontStyle =
                token.fontStyle !== null && (token.fontStyle & 1) === 1 ? "italic" : "normal";
              const highlighted =
                range !== null &&
                props.symbolHighlight?.start === range.start &&
                props.symbolHighlight.end === range.end;
              // Symbols take the long press, so they are not text-selectable; the rest is.
              return (
                <NativeText
                  key={`${start}:${token.content.length}`}
                  selectable={range === null}
                  suppressHighlighting
                  onLongPress={range ? () => onLongPressSymbol(index, range.start) : undefined}
                  style={{
                    color: token.color ?? undefined,
                    fontFamily: REVIEW_MONO_FONT_FAMILY,
                    fontWeight,
                    fontStyle,
                    backgroundColor: highlighted ? props.symbolHighlightColor : undefined,
                  }}
                >
                  {token.content.length > 0 ? renderVisibleWhitespace(token.content) : " "}
                </NativeText>
              );
            })
          : props.tokens && props.tokens.length > 0
            ? (() => {
                let offset = 0;
                return props.tokens.map((token) => {
                  const start = offset;
                  offset += token.content.length;

                  const fontWeight =
                    token.fontStyle !== null && (token.fontStyle & 2) === 2
                      ? ("700" as const)
                      : ("400" as const);
                  const fontStyle =
                    token.fontStyle !== null && (token.fontStyle & 1) === 1
                      ? ("italic" as const)
                      : ("normal" as const);

                  return (
                    <NativeText
                      key={`${start}:${token.content.length}:${token.color ?? ""}`}
                      selectable
                      selectionColorClassName={
                        Platform.OS === "android" ? "accent-focus/32" : undefined
                      }
                      style={{
                        color: token.color ?? undefined,
                        fontFamily: REVIEW_MONO_FONT_FAMILY,
                        fontWeight,
                        fontStyle,
                      }}
                    >
                      {token.content.length > 0 ? renderVisibleWhitespace(token.content) : " "}
                    </NativeText>
                  );
                });
              })()
            : renderVisibleWhitespace(props.line || " ")}
      </NativeText>
    </View>
  );
});

function useSourceFileModel(props: SourceFileSurfaceProps) {
  const { themeAppearance: theme } = useAppearancePreferences();
  const document = useMemo(() => prepareSourceFileDocument(props.contents), [props.contents]);
  const { contents: normalizedContents, lines } = document;
  const api = useAngelScript(isAngelScriptPath(props.path) ? props.workspace : undefined);
  const semantics = useMemo(
    () =>
      api
        ? angelScriptLineSemantics(normalizedContents, api)
        : new Map<number, AngelScriptSemanticToken[]>(),
    [api, normalizedContents],
  );
  const awaitLines = useMemo(
    () =>
      new Set(
        [...semantics]
          .filter(([, tokens]) => tokens.some((token) => token.kind === "await"))
          .map(([line]) => line),
      ),
    [semantics],
  );
  const rowsJson = useMemo(
    () =>
      api
        ? JSON.stringify(
            buildNativeSourceRows(lines).map((row, index) =>
              awaitLines.has(index + 1)
                ? { ...row, awaitBackground: angelScriptColors[theme].background }
                : row,
            ),
          )
        : document.rowsJson,
    [api, awaitLines, document.rowsJson, lines, theme],
  );
  const targetIndex =
    props.initialLine !== null && props.initialLine !== undefined && props.initialLine > 0
      ? Math.min(Math.floor(props.initialLine) - 1, Math.max(0, lines.length - 1))
      : null;
  const highlightAtom = useMemo(
    () =>
      sourceHighlightAtom({
        path: props.path,
        contents: normalizedContents,
        theme,
        ...(usesAngelScript(props.path, normalizedContents, api)
          ? { language: "angelscript" }
          : {}),
      }),
    [normalizedContents, props.path, theme, api],
  );
  const highlightResult = useAtomValue(highlightAtom);
  const rawTokens = AsyncResult.isSuccess(highlightResult) ? highlightResult.value : null;
  const tokens = useMemo(
    () =>
      rawTokens?.map((line, index) =>
        colorAngelScriptTokens(line, semantics.get(index + 1) ?? [], theme),
      ) ?? null,
    [rawTokens, semantics, theme],
  );
  const status: SourceHighlightStatus = AsyncResult.isFailure(highlightResult)
    ? "error"
    : AsyncResult.isSuccess(highlightResult)
      ? "ready"
      : "highlighting";

  return {
    api,
    normalizedContents,
    lines,
    rowsJson,
    status,
    targetIndex,
    theme,
    tokens,
    awaitLines,
  };
}

function SourceHighlightStatusView(props: { readonly status: SourceHighlightStatus }) {
  if (props.status === "highlighting") {
    return <LoadingStrip />;
  }
  if (props.status === "error") {
    return (
      <View className="border-b border-border bg-card px-4 py-2">
        <Text className="text-2xs font-t3-medium uppercase text-foreground-muted">Plain text</Text>
      </View>
    );
  }
  return null;
}

function useSourceFileRefresh(onRefresh: SourceFileSurfaceProps["onRefresh"]) {
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const handlePullToRefresh = useCallback(async () => {
    if (!onRefresh) {
      return;
    }
    setIsPullRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsPullRefreshing(false);
    }
  }, [onRefresh]);
  return { isPullRefreshing, handlePullToRefresh };
}

function NativeSourceFileSurface(
  props: SourceFileSurfaceProps & {
    readonly NativeView: ComponentType<NativeReviewDiffViewProps>;
  },
) {
  const { NativeView, onRefresh } = props;
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const safeArea = columnMetrics?.safeArea ?? insets;
  const { codeSurface, codeWordBreak, nativeSourceStyle } = useAppearanceCodeSurface();
  const { themeAppearance, themeId } = useAppearancePreferences();
  const appTheme = useUniwindTheme();
  const { width: viewportWidth } = useWindowDimensions();
  const { api, lines, normalizedContents, rowsJson, status, targetIndex, tokens } =
    useSourceFileModel(props);
  const codeNavigation = useSourceCodeNavigation({
    workspace: props.workspace,
    threadId: props.threadId,
    path: props.path,
    contents: normalizedContents,
    lines,
    api,
  });
  const { highlight: symbolHighlight, pressLineNumber, pressSymbol } = codeNavigation;
  const symbolHighlightJson = useMemo(
    () => nativeSymbolHighlightJson(symbolHighlight, lines),
    [lines, symbolHighlight],
  );
  const handlePressLine = useCallback<NonNullable<NativeReviewDiffViewProps["onPressLine"]>>(
    (event) => {
      const { gesture, region, column, rowId } = event.nativeEvent;
      const index = rowId?.startsWith("source-line:") ? Number(rowId.slice(12)) : NaN;
      if (gesture !== "longPress" || !Number.isInteger(index)) return;
      if (region === "gutter") pressLineNumber(index);
      else if (region === "code" && column !== undefined)
        pressSymbol(index, expandedColumnToOffset(lines[index] ?? "", column));
    },
    [lines, pressLineNumber, pressSymbol],
  );
  const { isPullRefreshing, handlePullToRefresh } = useSourceFileRefresh(onRefresh);
  const tokensJson = useMemo(() => JSON.stringify(buildNativeSourceTokens(tokens)), [tokens]);
  const selectedRowIdsJson = useMemo(
    () => JSON.stringify(targetIndex === null ? [] : [nativeSourceRowId(targetIndex)]),
    [targetIndex],
  );
  const themeJson = useMemo(
    () => JSON.stringify(createNativeReviewDiffTheme(themeAppearance, themeId, appTheme)),
    [appTheme, themeAppearance, themeId],
  );
  const styleJson = useMemo(() => JSON.stringify(nativeSourceStyle), [nativeSourceStyle]);
  const contentWidth = codeWordBreak
    ? Math.max(240, viewportWidth - codeSurface.gutterWidth - 24)
    : NATIVE_SOURCE_CONTENT_WIDTH;

  return (
    <View className="relative flex-1 bg-sheet">
      <SourceHighlightStatusView status={status} />
      <NativeView
        collapsable={false}
        testID="source-native-code-view"
        style={{ flex: 1 }}
        appearanceScheme={themeAppearance}
        contentResetKey={props.path}
        contentWidth={contentWidth}
        contentInsetTop={props.embedded ? 0 : (props.headerInsetTop ?? safeArea.top)}
        contentInsetBottom={props.embedded ? 0 : safeArea.bottom + 8}
        initialRowIndex={targetIndex ?? -1}
        rowHeight={nativeSourceStyle.rowHeight ?? codeSurface.rowHeight}
        rowsJson={rowsJson}
        selectedRowIdsJson={selectedRowIdsJson}
        symbolHighlightJson={symbolHighlightJson}
        onPressLine={handlePressLine}
        styleJson={styleJson}
        themeJson={themeJson}
        tokensJson={tokensJson}
        {...(onRefresh
          ? {
              refreshing: isPullRefreshing,
              onPullToRefresh: () => void handlePullToRefresh(),
            }
          : {})}
      />
      {codeNavigation.overlay}
    </View>
  );
}

function nativeSymbolHighlightJson(
  highlight: SymbolHighlight | null,
  lines: ReadonlyArray<string>,
): string {
  const line = highlight ? lines[highlight.lineIndex] : undefined;
  if (!highlight || line === undefined) return "";
  return JSON.stringify({
    rowId: nativeSourceRowId(highlight.lineIndex),
    start: offsetToExpandedColumn(line, highlight.start),
    end: offsetToExpandedColumn(line, highlight.end),
  });
}

function JavaScriptSourceFileSurface(props: SourceFileSurfaceProps) {
  const usesAutomaticInsets = Platform.OS === "ios" && !props.embedded;
  const foreground = useUniwindTheme()["--color-foreground"];
  const { codeSurface, codeWordBreak } = useAppearanceCodeSurface();
  const { api, normalizedContents, lines, status, targetIndex, tokens, awaitLines, theme } =
    useSourceFileModel(props);
  // Attachments (one selectable text) have no workspace to navigate or comment in.
  const codeNavigation = useSourceCodeNavigation({
    workspace: props.selectable ? undefined : props.workspace,
    threadId: props.selectable ? null : props.threadId,
    path: props.path,
    contents: normalizedContents,
    lines,
    api,
  });
  const { definitionsEnabled, commentsEnabled, highlight, pressLineNumber, pressSymbol } =
    codeNavigation;
  const symbolsByLine = useMemo(
    () => (definitionsEnabled ? lineNavigationTargets(props.path, normalizedContents) : null),
    [definitionsEnabled, normalizedContents, props.path],
  );
  const symbolHighlightColor = useUniwindTheme()["--color-subtle-strong"];
  const handleLongPressSymbol = useCallback(
    (index: number, offset: number) => {
      pressSymbol(index, offset);
    },
    [pressSymbol],
  );
  const selectableTokens = useMemo(
    () => (props.selectable ? boundedSelectableSourceTokens(tokens) : null),
    [props.selectable, tokens],
  );
  const listRef = useRef<FlatList<string>>(null);
  const { isPullRefreshing, handlePullToRefresh } = useSourceFileRefresh(props.onRefresh);
  const refreshControl = props.onRefresh ? (
    <RefreshControl refreshing={isPullRefreshing} onRefresh={() => void handlePullToRefresh()} />
  ) : undefined;

  useEffect(() => {
    if (targetIndex === null) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      listRef.current?.scrollToIndex({ index: targetIndex, animated: false, viewPosition: 0.3 });
    });
    return () => cancelAnimationFrame(frame);
  }, [props.path, targetIndex]);

  const renderLine = useCallback(
    ({ item, index }: { item: string; index: number }) => (
      <HighlightedSourceLine
        codeSurface={codeSurface}
        index={index}
        line={item}
        tokens={tokens?.[index] ?? null}
        awaitBackground={
          // Half strength like desktop and the native canvas, which tint this row at 50% alpha.
          awaitLines.has(index + 1) ? `${angelScriptColors[theme].background}80` : undefined
        }
        highlighted={index === targetIndex}
        wordBreak={codeWordBreak}
        symbols={symbolsByLine?.get(index)}
        symbolHighlight={highlight?.lineIndex === index ? highlight : null}
        symbolHighlightColor={symbolHighlightColor}
        onLongPressSymbol={symbolsByLine ? handleLongPressSymbol : undefined}
        onLongPressLineNumber={commentsEnabled ? pressLineNumber : undefined}
      />
    ),
    [
      codeSurface,
      codeWordBreak,
      targetIndex,
      tokens,
      awaitLines,
      theme,
      symbolsByLine,
      highlight,
      symbolHighlightColor,
      handleLongPressSymbol,
      commentsEnabled,
      pressLineNumber,
    ],
  );

  // One selectable text for the whole file. On iOS `uiTextView` renders a real `UITextView`,
  // which selects across every line, wraps, and lays out long documents through TextKit; on
  // Android the primitive is an RN `Text`, which selects across its nested children. Either
  // way "select all" takes the file rather than a line, which a `FlatList` row can never do
  // because each row is its own selection scope.
  const selectableBlock = props.selectable ? (
    <SourceText
      selectable
      selectionColorClassName={Platform.OS === "android" ? "accent-focus/32" : undefined}
      style={{
        color: foreground,
        fontFamily: REVIEW_MONO_FONT_FAMILY,
        fontSize: codeSurface.fontSize,
        lineHeight: codeSurface.rowHeight,
      }}
    >
      {selectableTokens
        ? lines.map((line, index) => {
            const lineTokens = selectableTokens[index] ?? null;
            const body =
              lineTokens && lineTokens.length > 0
                ? lineTokens.map((token, tokenIndex) => (
                    <SourceText
                      key={`${index}:${tokenIndex}`}
                      style={{
                        color: token.color ?? foreground,
                        fontWeight:
                          token.fontStyle !== null && (token.fontStyle & 2) === 2 ? "700" : "400",
                        fontStyle:
                          token.fontStyle !== null && (token.fontStyle & 1) === 1
                            ? "italic"
                            : "normal",
                      }}
                    >
                      {token.content}
                    </SourceText>
                  ))
                : line;
            return (
              <SourceText key={index}>
                {body}
                {index < lines.length - 1 ? "\n" : ""}
              </SourceText>
            );
          })
        : normalizedContents}
    </SourceText>
  ) : null;

  const list = (
    <FlatList
      ref={listRef}
      contentInsetAdjustmentBehavior={usesAutomaticInsets ? "automatic" : "never"}
      automaticallyAdjustsScrollIndicatorInsets={usesAutomaticInsets}
      refreshControl={refreshControl}
      data={lines}
      keyExtractor={(_line, index) => String(index)}
      initialNumToRender={80}
      maxToRenderPerBatch={80}
      windowSize={12}
      {...(codeWordBreak
        ? {}
        : {
            getItemLayout: (_data, index) => ({
              length: codeSurface.rowHeight,
              offset: codeSurface.rowHeight * index,
              index,
            }),
          })}
      contentContainerStyle={{
        minWidth: codeWordBreak ? undefined : "100%",
        paddingBottom: codeSurface.rowHeight,
        paddingTop: 8,
      }}
      renderItem={renderLine}
    />
  );

  // Workspace files retain their numbered, virtualized rows, with or without a line target.
  // Attachments opt into one selection scope for the entire document.
  const usesLineList = !props.selectable;
  const padded = (
    <ScrollView
      refreshControl={refreshControl}
      className="flex-1"
      contentInsetAdjustmentBehavior={usesAutomaticInsets ? "automatic" : "never"}
      automaticallyAdjustsScrollIndicatorInsets={usesAutomaticInsets}
      contentContainerStyle={{
        paddingBottom: codeSurface.rowHeight,
        paddingHorizontal: 12,
        paddingTop: 8,
      }}
    >
      {selectableBlock}
    </ScrollView>
  );

  return (
    <View className="relative flex-1 bg-sheet">
      <SourceHighlightStatusView status={status} />
      {usesLineList ? (
        codeWordBreak ? (
          list
        ) : (
          <ScrollView horizontal bounces={false} className="flex-1">
            {list}
          </ScrollView>
        )
      ) : codeWordBreak ? (
        padded
      ) : (
        // Without wrapping the text keeps its natural width and the reader pans to it.
        <ScrollView horizontal bounces={false} className="flex-1">
          {padded}
        </ScrollView>
      )}
      {codeNavigation.overlay}
    </View>
  );
}

export function SourceFileSurface(props: SourceFileSurfaceProps) {
  const NativeView = resolveNativeReviewDiffView();
  const { codeWordBreak } = useAppearanceCodeSurface();
  // The native canvas draws source lines without text selection or wrapping. Attachments
  // need one selectable text view in either wrap mode; workspace line navigation can still
  // use the canvas when wrapping is disabled.
  const surface =
    NativeView && !codeWordBreak && !props.selectable ? (
      <NativeSourceFileSurface {...props} NativeView={NativeView} />
    ) : (
      <JavaScriptSourceFileSurface {...props} />
    );
  return surface;
}
