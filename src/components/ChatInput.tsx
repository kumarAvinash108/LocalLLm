import React, { useState, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  Image,
  Alert,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Colors } from '../theme/colors';
import { FileAttachment, ImageAttachment, WebSearchResult } from '../types';
import {
  MAX_IMAGES_PER_MESSAGE,
  captureChatImage,
  pickChatImages,
  prepareImageAttachments,
} from '../services/chatImages';
import {
  MAX_FILES_PER_MESSAGE,
  isRasterImageAsset,
  pickChatFiles,
  prepareFileAttachments,
} from '../services/chatFiles';
import { searchWeb } from '../services/webSearch';
import { formatFileSize } from '../services/fileParser';
import { isOcrAvailable } from '../services/ocr';
import { isImageRecognitionAvailable } from '../services/imageRecognition';

interface ChatInputProps {
  onSend: (
    text: string,
    images: ImageAttachment[],
    files: FileAttachment[],
    webResults: WebSearchResult[],
  ) => void;
  disabled?: boolean;
  onStop?: () => void;
  isGenerating?: boolean;
}

function fileIconName(fileType: string): keyof typeof Ionicons.glyphMap {
  switch (fileType) {
    case 'pdf':
    case 'txt':
    case 'md':
    case 'markdown':
    case 'docx':
    case 'odt':
    case 'rtf':
    case 'epub':
      return 'document-text-outline';
    case 'csv':
    case 'tsv':
    case 'xlsx':
    case 'ods':
      return 'grid-outline';
    case 'json':
    case 'jsonl':
    case 'xml':
    case 'html':
    case 'htm':
    case 'js':
    case 'ts':
    case 'tsx':
    case 'jsx':
    case 'py':
    case 'java':
    case 'kt':
    case 'swift':
    case 'c':
    case 'cpp':
    case 'go':
    case 'rs':
    case 'sql':
    case 'yaml':
    case 'yml':
      return 'code-slash-outline';
    case 'zip':
      return 'archive-outline';
    default:
      return 'document-outline';
  }
}

export function ChatInput({ onSend, disabled, onStop, isGenerating }: ChatInputProps) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [files, setFiles] = useState<FileAttachment[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [attachingKind, setAttachingKind] = useState<'image' | 'file' | null>(null);
  const [webSearchOn, setWebSearchOn] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchInFlightRef = useRef(false);
  const inputRef = useRef<TextInput>(null);
  const insets = useSafeAreaInsets();

  const canAttachMoreImages = attachments.length < MAX_IMAGES_PER_MESSAGE && !attaching && !disabled;
  const canAttachMoreFiles = files.length < MAX_FILES_PER_MESSAGE && !attaching && !disabled;

  const handlePicked = async (picked: { uri: string; width?: number; height?: number }[]) => {
    if (picked.length === 0) return;
    const room = MAX_IMAGES_PER_MESSAGE - attachments.length;
    if (room <= 0) {
      Alert.alert('Limit reached', `You can attach up to ${MAX_IMAGES_PER_MESSAGE} images per message.`);
      return;
    }
    setAttaching(true);
    setAttachingKind('image');
    try {
      const prepared = await prepareImageAttachments(picked.slice(0, room));
      setAttachments((prev) => [...prev, ...prepared].slice(0, MAX_IMAGES_PER_MESSAGE));
    } catch (e) {
      Alert.alert('Could not attach images', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setAttaching(false);
      setAttachingKind(null);
    }
  };

  const handleAttachFilePress = async () => {
    if (!canAttachMoreFiles || isGenerating) return;
    try {
      const picked = await pickChatFiles();
      if (picked.length === 0) return;

      const pickedImages = picked.filter(isRasterImageAsset);
      const pickedDocs = picked.filter((item) => !isRasterImageAsset(item));

      if (pickedDocs.length > 0) {
        const fileRoom = MAX_FILES_PER_MESSAGE - files.length;
        if (fileRoom <= 0) {
          Alert.alert(
            t('chat.fileLimitTitle', 'Limit reached'),
            t('chat.fileLimitMessage', `You can attach up to ${MAX_FILES_PER_MESSAGE} files per message.`),
          );
        } else {
          setAttaching(true);
          setAttachingKind('file');
          try {
            const prepared = await prepareFileAttachments(pickedDocs.slice(0, fileRoom));
            setFiles((prev) => [...prev, ...prepared].slice(0, MAX_FILES_PER_MESSAGE));
          } finally {
            setAttaching(false);
            setAttachingKind(null);
          }
        }
      }

      if (pickedImages.length > 0) {
        await handlePicked(pickedImages.map((img) => ({ uri: img.uri })));
      }
    } catch (e) {
      Alert.alert(
        t('chat.attachFileError', 'Could not attach file'),
        e instanceof Error ? e.message : 'Please try again.',
      );
    }
  };

  const handleAttachPress = () => {
    if (!canAttachMoreImages) return;
    const visionAvailable = isOcrAvailable() || isImageRecognitionAvailable();
    if (!visionAvailable) {
      Alert.alert(
        'Vision needs a dev build',
        'Image analysis runs on-device and needs a custom dev build (Expo Go has no vision modules). You can still attach images, but text + object recognition may be unavailable.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Photo library',
            onPress: () => pickChatImages().then(handlePicked).catch((e) => Alert.alert('Could not open library', e instanceof Error ? e.message : 'Please try again.')),
          },
          {
            text: 'Camera',
            onPress: () => captureChatImage().then((p) => p && handlePicked([p])).catch((e) => Alert.alert('Could not open camera', e instanceof Error ? e.message : 'Please try again.')),
          },
        ],
      );
      return;
    }
    Alert.alert('Attach image', 'Text + objects are read on-device (offline) and sent to the model with your message.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Photo library',
        onPress: () => pickChatImages().then(handlePicked).catch((e) => Alert.alert('Could not open library', e instanceof Error ? e.message : 'Please try again.')),
      },
      {
        text: 'Camera',
        onPress: () => captureChatImage().then((p) => p && handlePicked([p])).catch((e) => Alert.alert('Could not open camera', e instanceof Error ? e.message : 'Please try again.')),
      },
    ]);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const removeFile = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const commitSend = (trimmed: string, webResults?: WebSearchResult[]) => {
    onSend(trimmed, attachments, files, webResults ?? []);
    setText('');
    setAttachments([]);
    setFiles([]);
    inputRef.current?.focus();
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if (
      (!trimmed && attachments.length === 0 && files.length === 0) ||
      disabled ||
      isGenerating ||
      attaching ||
      searching ||
      searchInFlightRef.current
    ) {
      return;
    }

    // Web search needs a text query — skip for file/image-only sends.
    if (webSearchOn && trimmed) {
      searchInFlightRef.current = true;
      setSearching(true);
      let results: WebSearchResult[] | null = null;
      try {
        results = await searchWeb(trimmed, { lang: i18n.language });
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Please try again.';
        Alert.alert(t('chat.searchFailedTitle', 'Web search failed'), message, [
          {
            text: t('chat.sendWithoutSearch', 'Send without search'),
            onPress: () => commitSend(trimmed),
          },
          { text: t('settings.cancel', 'Cancel'), style: 'cancel' },
        ]);
      } finally {
        searchInFlightRef.current = false;
        setSearching(false);
      }
      if (results) commitSend(trimmed, results);
      return;
    }

    commitSend(trimmed);
  };

  const hasAttachments = attachments.length > 0 || files.length > 0;
  const sendable =
    (text.trim().length > 0 || hasAttachments) &&
    !disabled &&
    !isGenerating &&
    !attaching &&
    !searching;

  const placeholderText =
    files.length > 0 && attachments.length > 0
      ? t('chat.askAboutAttachments', 'Ask about the attached files & images...')
      : files.length > 0
        ? t('chat.askAboutFiles', 'Ask about the file(s)...')
        : attachments.length > 0
          ? t('chat.askAboutImages', 'Ask about the image(s)...')
          : t('chat.placeholder', 'Message LocalLLM...');

  const statusLine = searching
    ? t('chat.searchingWeb', 'Searching the web…')
    : attaching
      ? attachingKind === 'file'
        ? t('chat.readingFiles', 'Reading file(s) on-device…')
        : t('chat.visionAnalyzing', 'Analyzing image(s) on-device…')
      : [
          webSearchOn ? t('chat.webSearchOn', 'web search on — live results will be used') : '',
          files.length > 0
            ? `${files.length} ${t('chat.filesReadOffline', 'file(s) • read offline')}`
            : '',
          attachments.length > 0
            ? `${attachments.length} ${t('chat.visionIncluded', 'image(s) • text + objects read offline')}`
            : '',
        ]
          .filter(Boolean)
          .join('  ·  ');

  return (
    <View style={[styles.wrapper, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <View style={styles.container}>
        {hasAttachments && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.previewStrip}>
            {files.map((f) => {
              const isWarn = f.extractState === 'error' || f.extractState === 'unsupported' || f.extractState === 'empty';
              const meta = [f.fileType.toUpperCase(), formatFileSize(f.size)].filter(Boolean).join(' · ');
              return (
                <View key={f.id} style={[styles.fileChip, isWarn && styles.fileChipWarn]}>
                  <View style={styles.fileIconBox}>
                    <Ionicons
                      name={fileIconName(f.fileType)}
                      size={18}
                      color={isWarn ? Colors.dark.warning : Colors.dark.primary}
                    />
                  </View>
                  <View style={styles.fileChipText}>
                    <Text style={styles.fileChipName} numberOfLines={1}>
                      {f.name}
                    </Text>
                    <Text style={styles.fileChipMeta} numberOfLines={1}>
                      {f.extractState === 'done'
                        ? meta || f.extractNote || 'Ready'
                        : f.extractNote || meta}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.fileRemoveBtn}
                    onPress={() => removeFile(f.id)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Ionicons name="close-circle" size={18} color={Colors.dark.textSecondary} />
                  </TouchableOpacity>
                </View>
              );
            })}
            {attachments.map((a) => (
              <View key={a.id} style={styles.thumbWrap}>
                <Image source={{ uri: a.uri }} style={styles.thumb} />
                {a.ocrState === 'done' && (
                  <View style={styles.ocrBadge}>
                    <Ionicons name="document-text" size={10} color="#fff" />
                  </View>
                )}
                {a.ocrState === 'empty' && (
                  <View style={[styles.ocrBadge, styles.ocrEmpty]}>
                    <Text style={styles.ocrEmptyText}>No text</Text>
                  </View>
                )}
                {a.ocrState === 'error' && (
                  <View style={[styles.ocrBadge, styles.ocrError]}>
                    <Ionicons name="warning" size={10} color="#fff" />
                  </View>
                )}
                {a.labelState === 'done' && (
                  <View style={[styles.ocrBadge, styles.labelBadge]}>
                    <Ionicons name="pricetag" size={10} color="#fff" />
                  </View>
                )}
                {a.labelState === 'error' && a.ocrState !== 'error' && (
                  <View style={[styles.ocrBadge, styles.ocrError]}>
                    <Ionicons name="warning" size={10} color="#fff" />
                  </View>
                )}
                <TouchableOpacity
                  style={styles.removeButton}
                  onPress={() => removeAttachment(a.id)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <Ionicons name="close-circle" size={18} color="#fff" />
                </TouchableOpacity>
              </View>
            ))}
          </ScrollView>
        )}
        <View style={styles.inputContainer}>
          <TouchableOpacity
            style={[styles.attachButton, webSearchOn && styles.webSearchActive]}
            onPress={() => setWebSearchOn((v) => !v)}
            disabled={disabled || isGenerating || searching}
            activeOpacity={0.7}
            accessibilityLabel={t('chat.webSearch', 'Toggle web search')}
            accessibilityState={{ selected: webSearchOn }}>
            {searching ? (
              <ActivityIndicator size="small" color={Colors.dark.primary} />
            ) : (
              <Ionicons
                name={webSearchOn ? 'globe' : 'globe-outline'}
                size={21}
                color={webSearchOn ? Colors.dark.primary : Colors.dark.textSecondary}
              />
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.attachButton, !canAttachMoreFiles && styles.attachDisabled]}
            onPress={handleAttachFilePress}
            disabled={!canAttachMoreFiles || isGenerating}
            activeOpacity={0.7}
            accessibilityLabel={t('chat.attachFile', 'Upload file (PDF, TXT, Docs)')}>
            {attaching && attachingKind === 'file' ? (
              <ActivityIndicator size="small" color={Colors.dark.textSecondary} />
            ) : (
              <Ionicons
                name="document-attach-outline"
                size={21}
                color={canAttachMoreFiles ? Colors.dark.textSecondary : Colors.dark.textTertiary}
              />
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.attachButton, !canAttachMoreImages && styles.attachDisabled]}
            onPress={handleAttachPress}
            disabled={!canAttachMoreImages || isGenerating}
            activeOpacity={0.7}
            accessibilityLabel={t('chat.attachImage', 'Attach image')}>
            {attaching && attachingKind === 'image' ? (
              <ActivityIndicator size="small" color={Colors.dark.textSecondary} />
            ) : (
              <Ionicons
                name="image-outline"
                size={22}
                color={canAttachMoreImages ? Colors.dark.textSecondary : Colors.dark.textTertiary}
              />
            )}
          </TouchableOpacity>
          <TextInput
            ref={inputRef}
            style={styles.input}
            value={text}
            onChangeText={setText}
            placeholder={placeholderText}
            placeholderTextColor={Colors.dark.textTertiary}
            multiline
            maxLength={8000}
            editable={!disabled && !searching}
            onSubmitEditing={handleSend}
            blurOnSubmit={false}
          />
          {isGenerating ? (
            <TouchableOpacity
              style={[styles.button, styles.stopButton]}
              onPress={onStop}
              activeOpacity={0.7}>
              <Ionicons name="stop" size={18} color="#fff" />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.button, sendable ? styles.activeButton : styles.inactiveButton]}
              onPress={handleSend}
              disabled={!sendable}
              activeOpacity={0.7}>
              <Ionicons
                name="arrow-up"
                size={20}
                color={sendable ? '#fff' : Colors.dark.textTertiary}
              />
            </TouchableOpacity>
          )}
        </View>
        <View style={styles.disclaimer}>
          <Ionicons name="information-circle" size={12} color={Colors.dark.textTertiary} />
          {!!statusLine && <Text style={styles.disclaimerText}>{statusLine}</Text>}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
  },
  container: {
    paddingHorizontal: 12,
    paddingBottom: 8,
    backgroundColor: Colors.dark.background,
  },
  previewStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.dark.surface,
    borderWidth: 1,
    borderColor: Colors.dark.inputBorder,
    borderRadius: 12,
    paddingVertical: 7,
    paddingLeft: 8,
    paddingRight: 6,
    maxWidth: 210,
    gap: 8,
  },
  fileChipWarn: {
    borderColor: Colors.dark.warning,
  },
  fileIconBox: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: Colors.dark.inputBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileChipText: {
    flex: 1,
    minWidth: 70,
  },
  fileChipName: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.dark.text,
  },
  fileChipMeta: {
    fontSize: 10,
    color: Colors.dark.textTertiary,
    marginTop: 1,
  },
  fileRemoveBtn: {
    marginLeft: 2,
  },
  thumbWrap: {
    width: 56,
    height: 56,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: Colors.dark.inputBackground,
    borderWidth: 1,
    borderColor: Colors.dark.inputBorder,
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  ocrBadge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 8,
    paddingHorizontal: 5,
    paddingVertical: 2,
    flexDirection: 'row',
    alignItems: 'center',
  },
  ocrEmpty: {
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  ocrEmptyText: {
    fontSize: 9,
    color: '#fff',
  },
  ocrError: {
    backgroundColor: 'rgba(180,40,40,0.85)',
  },
  labelBadge: {
    left: undefined,
    right: 4,
    backgroundColor: 'rgba(20,110,60,0.85)',
  },
  removeButton: {
    position: 'absolute',
    top: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 9,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    backgroundColor: Colors.dark.inputBackground,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: Colors.dark.inputBorder,
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  attachButton: {
    width: 34,
    height: 36,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachDisabled: {
    opacity: 0.4,
  },
  webSearchActive: {
    backgroundColor: 'rgba(16, 163, 127, 0.16)',
    borderRadius: 17,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: Colors.dark.text,
    paddingHorizontal: 6,
    paddingVertical: 8,
    maxHeight: 120,
    lineHeight: 20,
  },
  button: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  activeButton: {
    backgroundColor: Colors.dark.primary,
  },
  inactiveButton: {
    backgroundColor: 'transparent',
  },
  stopButton: {
    backgroundColor: Colors.dark.danger,
  },
  disclaimer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 6,
  },
  disclaimerText: {
    fontSize: 11,
    color: Colors.dark.textTertiary,
  },
});
