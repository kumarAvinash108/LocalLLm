import React, { memo, useState } from 'react';
import { View, Text, StyleSheet, Image, TouchableOpacity, ActivityIndicator, Linking } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { FileAttachment, Message, WebSearchResult, WebSearchSource } from '../types';
import { Colors } from '../theme/colors';
import { formatLabels } from '../services/imageRecognition';
import { formatFileSize } from '../services/fileParser';
import { shareMessageText } from '../services/chatExport';

interface ChatMessageProps {
  message: Message;
  isLast?: boolean;
}

function VisionNote({ message }: { message: Message }) {
  const [expanded, setExpanded] = useState(false);
  const images = message.images ?? [];
  if (images.length === 0) return null;
  const withText = images.filter((i) => i.ocrState === 'done' && i.ocrText);
  const withLabels = images.filter(
    (i) => i.labelState === 'done' && i.labels && i.labels.length > 0,
  );
  const emptyOcr = images.filter((i) => i.ocrState === 'empty').length;
  const emptyLabels = images.filter((i) => i.labelState === 'empty').length;
  const failed = images.filter(
    (i) =>
      (i.ocrState === 'error' || i.ocrState === 'pending') &&
      (i.labelState === 'error' || i.labelState === 'pending' || i.labelState === undefined),
  ).length;
  const hasAnalysis = withText.length > 0 || withLabels.length > 0;
  return (
    <View style={styles.ocrBox}>
      <TouchableOpacity
        style={styles.ocrHeader}
        onPress={() => setExpanded((v) => !v)}
        activeOpacity={0.7}>
        <Ionicons name="scan-outline" size={13} color={Colors.dark.textSecondary} />
        <Text style={styles.ocrHeaderText}>
          {hasAnalysis
            ? `${withLabels.length > 0 ? `${withLabels.length} image(s) • objects recognized` : ''}${withLabels.length > 0 && withText.length > 0 ? ' + ' : ''}${withText.length > 0 ? 'OCR text included' : ''}`
            : emptyOcr > 0 && emptyLabels > 0 && failed === 0
              ? 'Nothing recognizable found in image(s)'
              : failed > 0
                ? 'Image analysis unavailable (vision needs a dev build)'
                : 'Image attached — analysis pending…'}
        </Text>
        {hasAnalysis && (
          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={14}
            color={Colors.dark.textTertiary}
          />
        )}
      </TouchableOpacity>
      {expanded && (
        <>
          {images.map((img, idx) =>
            img.sceneDescription ? (
              <Text key={`${img.id}-scene`} style={styles.ocrText} selectable>
                {`Image ${idx + 1} scene:\n${img.sceneDescription}`}
              </Text>
            ) : null,
          )}
          {withLabels.map((img, idx) => (
            <Text key={`${img.id}-labels`} style={styles.ocrText} selectable>
              {`Image ${idx + 1} objects:\n${formatLabels(img.labels ?? [])}`}
            </Text>
          ))}
          {withText.map((img, idx) => (
            <Text key={`${img.id}-ocr`} style={styles.ocrText} selectable>
              {`Image ${idx + 1} text:\n${img.ocrText}`}
            </Text>
          ))}
        </>
      )}
    </View>
  );
}

function FileAttachmentsBlock({ files }: { files: FileAttachment[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  if (files.length === 0) return null;

  return (
    <View style={styles.fileList}>
      {files.map((file) => {
        const hasText = file.extractState === 'done' && !!file.extractedText;
        const expanded = expandedId === file.id;
        const metaParts = [
          file.fileType.toUpperCase(),
          formatFileSize(file.size),
          file.extractNote,
        ].filter(Boolean);
        const preview = file.extractedText
          ? file.extractedText.length > 1500
            ? `${file.extractedText.slice(0, 1500).trimEnd()}\n…`
            : file.extractedText
          : '';

        return (
          <View key={file.id} style={styles.fileCard}>
            <TouchableOpacity
              style={styles.fileCardHeader}
              onPress={() => hasText && setExpandedId(expanded ? null : file.id)}
              activeOpacity={hasText ? 0.7 : 1}>
              <Ionicons
                name={file.fileType === 'zip' ? 'archive-outline' : 'document-text-outline'}
                size={16}
                color={hasText ? Colors.dark.primary : Colors.dark.warning}
              />
              <View style={styles.fileCardInfo}>
                <Text style={styles.fileCardName} numberOfLines={1}>
                  {file.name}
                </Text>
                <Text style={styles.fileCardMeta} numberOfLines={2}>
                  {metaParts.join(' · ')}
                </Text>
              </View>
              {hasText && (
                <Ionicons
                  name={expanded ? 'chevron-up' : 'chevron-down'}
                  size={14}
                  color={Colors.dark.textTertiary}
                />
              )}
            </TouchableOpacity>
            {expanded && !!preview && (
              <Text style={styles.ocrText} selectable>
                {preview}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].replace(/^www\./, '') : url;
}

function sourceLabel(source?: WebSearchSource): string {
  switch (source) {
    case 'wikipedia':
      return 'Wikipedia';
    case 'duckduckgo-instant':
      return 'DuckDuckGo answers';
    default:
      // Results saved before the fallback chain existed have no source.
      return 'DuckDuckGo';
  }
}

function WebResultsBlock({ results }: { results: WebSearchResult[] }) {
  const [expanded, setExpanded] = useState(false);
  if (results.length === 0) return null;
  const providers = Array.from(new Set(results.map((r) => sourceLabel(r.source))));

  return (
    <View style={styles.fileList}>
      <View style={styles.fileCard}>
        <TouchableOpacity
          style={styles.fileCardHeader}
          onPress={() => setExpanded((v) => !v)}
          activeOpacity={0.7}>
          <Ionicons name="globe-outline" size={16} color={Colors.dark.primary} />
          <View style={styles.fileCardInfo}>
            <Text style={styles.fileCardName}>
              {results.length} web result{results.length > 1 ? 's' : ''} ·{' '}
              {providers.join(' + ')}
            </Text>
            <Text style={styles.fileCardMeta}>Used for an up-to-date answer · tap to open</Text>
          </View>
          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={14}
            color={Colors.dark.textTertiary}
          />
        </TouchableOpacity>
        {expanded && (
          <View style={styles.webResultList}>
            {results.map((r, idx) => (
              <TouchableOpacity
                key={`${r.url}-${idx}`}
                style={styles.webResultRow}
                onPress={() => {
                  Linking.openURL(r.url).catch(() => {});
                }}
                activeOpacity={0.7}>
                <Text style={styles.webResultTitle} numberOfLines={1}>
                  {`${idx + 1}. ${r.title}`}
                </Text>
                <Text style={styles.webResultUrl} numberOfLines={1}>
                  {hostOf(r.url)}
                </Text>
                {!!r.snippet && (
                  <Text style={styles.webResultSnippet} numberOfLines={2}>
                    {r.snippet}
                  </Text>
                )}
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

// Memoized: every streaming token re-renders the chat list, and without
// memo every bubble (not just the streaming one) would re-render each
// time — wasted layout/GPU work that drains battery during generation.
export const ChatMessage = memo(function ChatMessage({ message, isLast }: ChatMessageProps) {
  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  const images = message.images ?? [];
  const files = message.files ?? [];
  const webResults = message.webResults ?? [];

  if (isAssistant && !message.content) {
    return (
      <View style={[styles.container, styles.assistantContainer]}>
        <View style={styles.avatarContainer}>
          <View style={[styles.avatar, styles.assistantAvatar]}>
            <Ionicons name="flash" size={14} color="#fff" />
          </View>
        </View>
        <View style={[styles.bubble, styles.assistantBubble]}>
          <ActivityIndicator size="small" color={Colors.dark.primary} />
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        isUser ? styles.userContainer : styles.assistantContainer,
      ]}>
      {isAssistant && (
        <View style={styles.avatarContainer}>
          <View style={[styles.avatar, styles.assistantAvatar]}>
            <Ionicons name="flash" size={14} color="#fff" />
          </View>
        </View>
      )}
      <View
        style={[
          styles.bubble,
          isUser ? styles.userBubble : styles.assistantBubble,
        ]}>
        {files.length > 0 && <FileAttachmentsBlock files={files} />}
        {webResults.length > 0 && <WebResultsBlock results={webResults} />}
        {images.length > 0 && (
          <View style={styles.imageGrid}>
            {images.map((img) => (
              <Image
                key={img.id}
                source={{ uri: img.uri }}
                style={styles.attachedImage}
                resizeMode="cover"
              />
            ))}
          </View>
        )}
        {!!message.content && (
          <Text
            style={[styles.text, isUser ? styles.userText : styles.assistantText]}
            selectable>
            {message.content}
          </Text>
        )}
        {isUser && <VisionNote message={message} />}
        {!!message.content && (
          <View style={[styles.messageFooter, isUser ? styles.messageFooterUser : styles.messageFooterAssistant]}>
            <TouchableOpacity
              onPress={() => void shareMessageText(message)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              style={styles.messageActionButton}
              activeOpacity={0.6}>
              <Ionicons name="share-outline" size={13} color={Colors.dark.textTertiary} />
            </TouchableOpacity>
          </View>
        )}
      </View>
      {isUser && (
        <View style={styles.avatarContainer}>
          <View style={[styles.avatar, styles.userAvatar]}>
            <Ionicons name="person" size={14} color="#fff" />
          </View>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 8,
    maxWidth: '100%',
  },
  userContainer: {
    justifyContent: 'flex-end',
  },
  assistantContainer: {
    justifyContent: 'flex-start',
  },
  avatarContainer: {
    marginTop: 2,
  },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  userAvatar: {
    backgroundColor: '#555',
    marginLeft: 8,
  },
  assistantAvatar: {
    backgroundColor: Colors.dark.primary,
    marginRight: 8,
  },
  bubble: {
    maxWidth: '75%',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  userBubble: {
    backgroundColor: Colors.dark.userMessage,
    borderBottomRightRadius: 4,
  },
  assistantBubble: {
    backgroundColor: 'transparent',
    paddingHorizontal: 0,
    paddingVertical: 4,
  },
  imageGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  fileList: {
    gap: 6,
    marginBottom: 6,
  },
  fileCard: {
    backgroundColor: 'rgba(0,0,0,0.22)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  fileCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fileCardInfo: {
    flex: 1,
  },
  fileCardName: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.dark.text,
  },
  fileCardMeta: {
    fontSize: 11,
    color: Colors.dark.textSecondary,
    marginTop: 1,
  },
  webResultList: {
    marginTop: 6,
    gap: 6,
  },
  webResultRow: {
    backgroundColor: 'rgba(0,0,0,0.18)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  webResultTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.dark.text,
  },
  webResultUrl: {
    fontSize: 11,
    color: Colors.dark.primary,
    marginTop: 1,
  },
  webResultSnippet: {
    fontSize: 11,
    color: Colors.dark.textSecondary,
    marginTop: 2,
    lineHeight: 15,
  },
  attachedImage: {
    width: 140,
    height: 140,
    borderRadius: 12,
    backgroundColor: Colors.dark.inputBackground,
  },
  text: {
    fontSize: 15,
    lineHeight: 22,
  },
  userText: {
    color: Colors.dark.text,
  },
  assistantText: {
    color: Colors.dark.text,
  },
  ocrBox: {
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.15)',
    paddingTop: 6,
  },
  ocrHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  ocrHeaderText: {
    flex: 1,
    fontSize: 12,
    color: Colors.dark.textSecondary,
  },
  ocrText: {
    marginTop: 4,
    fontSize: 12,
    lineHeight: 17,
    color: Colors.dark.textSecondary,
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: 8,
    padding: 8,
  },
  messageFooter: {
    flexDirection: 'row',
    marginTop: 6,
  },
  messageFooterUser: {
    justifyContent: 'flex-end',
  },
  messageFooterAssistant: {
    justifyContent: 'flex-start',
  },
  messageActionButton: {
    padding: 2,
    opacity: 0.8,
  },
});
