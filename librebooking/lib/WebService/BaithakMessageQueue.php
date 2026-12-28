<?php

/**
 * Baithak: the WhatsApp and Slack messages that still have to go out, one file per receiver in baithak-files/messages.
 *
 * - A message is queued first and sent right after that. Its file goes away when it is sent.
 * - Jobs/baithak_send_pending.php (cron, every 5 minutes) sends again what failed, up to MAX_RETRIES times.
 * - The lock on the file lets only one process send a message. A process that dies loses its lock, so cron takes over.
 */
class BaithakMessageQueue
{
    public const MAX_RETRIES = 3;

    /** Seconds in which only the process that queued a message sends it. */
    private const FIRST_TRY = 300;

    private static function Dir(): string
    {
        $dir = ROOT_DIR . 'baithak-files/messages/';
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
        }
        return $dir;
    }

    /**
     * Queues one message for each receiver.
     * @param array[] $receivers ['kind' => 'whatsapp' or 'slack', 'to' => ..., 'name' => ...]
     * @return string[] the files, in the same order
     */
    public static function Add(string $ref, string $template, array $receivers): array
    {
        $files = [];
        foreach ($receivers as $receiver) {
            $file = self::Dir() . bin2hex(random_bytes(16));
            $entry = ['ref' => $ref, 'template' => $template, 'tries' => 0, 'after' => time() + self::FIRST_TRY] + $receiver;
            // Written under another name first, so cron never reads half a file.
            if (file_put_contents("$file.tmp", json_encode($entry, JSON_THROW_ON_ERROR)) === false || !rename("$file.tmp", $file)) {
                throw new RuntimeException('The message queue could not be written.');
            }
            $files[] = $file;
        }
        return $files;
    }

    /** @return array<string, string[]> the files that are due, by booking ID */
    public static function Due(): array
    {
        $due = [];
        foreach (glob(self::Dir() . '*') ?: [] as $file) {
            $entry = json_decode((string)@file_get_contents($file), true);
            if (is_array($entry) && !str_ends_with($file, '.tmp') && $entry['after'] <= time()) {
                $due[$entry['ref']][] = $file;
            }
        }
        return $due;
    }

    /**
     * Sends one queued message. $send gets the entry and throws when the message did not go out.
     * Returns ['name' => ..., 'sent' => bool, 'retry' => bool], or null when another process has the message.
     */
    public static function Send(string $file, callable $send): ?array
    {
        $handle = @fopen($file, 'r+');
        if ($handle === false) {
            return null;
        }
        try {
            if (!flock($handle, LOCK_EX | LOCK_NB)) {
                return null;
            }
            clearstatcache(true, $file);
            $entry = json_decode((string)stream_get_contents($handle), true);
            if (!is_file($file) || !is_array($entry)) {
                return null; // Another process has just finished it.
            }
            // Counted before the send, so a message that stops the process is not tried forever.
            $entry['tries']++;
            $entry['after'] = time();
            rewind($handle);
            ftruncate($handle, 0);
            fwrite($handle, json_encode($entry, JSON_THROW_ON_ERROR));
            fflush($handle);

            $retry = $entry['tries'] <= self::MAX_RETRIES;
            $again = $entry['tries'] > 1 ? ' (retry ' . ($entry['tries'] - 1) . ')' : '';
            try {
                $id = $send($entry);
                unlink($file);
                BaithakWhatsApp::Record($entry['ref'], $entry['template'], "sent {$entry['name']}$again $id");
                return ['name' => $entry['name'], 'sent' => true, 'retry' => false];
            } catch (Throwable $e) {
                if (!$retry) {
                    unlink($file);
                }
                BaithakWhatsApp::Record($entry['ref'], $entry['template'], "FAILED {$entry['name']}$again: " . $e->getMessage() . ($retry ? '' : ' No more retries.'));
                return ['name' => $entry['name'], 'sent' => false, 'retry' => $retry];
            }
        } finally {
            fclose($handle);
        }
    }

    public static function Drop(array $files): void
    {
        array_map('unlink', array_filter($files, 'is_file'));
    }
}
