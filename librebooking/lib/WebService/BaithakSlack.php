<?php

/**
 * Baithak: a Slack DM to each staff member who has a Slack account saved, with the booking PDF.
 * It goes out from the server at the same times as the WhatsApp message. The customer gets nothing on Slack.
 * The bot token is 'slack_token' in config/baithak_whatsapp.php. Every result is one line in baithak-files/whatsapp.log.
 */
class BaithakSlack
{
    /** Returns one ['name' => ..., 'sent' => bool] for each staff member with a Slack account. */
    public static function Send(array $settings, array $b, string $template, array $staff): array
    {
        $token = $settings['slack_token'] ?? '';
        $results = [];
        $pdf = null;
        foreach ($staff as $person) {
            $user = $person['slack'] ?? '';
            if ($token === '' || $user === '') {
                continue;
            }
            $name = $person['name'] . ' (Slack)';
            try {
                $pdf ??= BaithakWhatsApp::Pdf($b);
                self::Dm($token, $user, self::Text($b, $template), $pdf);
                BaithakWhatsApp::Record($b['ref'], $template, "sent $name");
                $results[] = ['name' => $name, 'sent' => true];
            } catch (Throwable $e) {
                BaithakWhatsApp::Record($b['ref'], $template, "FAILED $name: " . $e->getMessage());
                $results[] = ['name' => $name, 'sent' => false];
            }
        }
        return $results;
    }

    /** The people of the workspace, for the list on the staff screen. */
    public static function Members(string $token): array
    {
        $members = [];
        foreach (self::Call($token, 'users.list', ['limit' => 200])['members'] ?? [] as $m) {
            if (empty($m['deleted']) && empty($m['is_bot']) && $m['id'] !== 'USLACKBOT') {
                $members[] = ['id' => $m['id'], 'name' => ($m['profile']['real_name'] ?? '') ?: $m['name']];
            }
        }
        usort($members, static fn($a, $b) => strcasecmp($a['name'], $b['name']));
        return $members;
    }

    private static function Text(array $b, string $template): string
    {
        // Slack reads <, > and & as markup, so they are escaped.
        $e = static fn($v): string => str_replace(['&', '<', '>'], ['&amp;', '&lt;', '&gt;'], (string)$v);
        $rs = static fn(int $n): string => '₹' . number_format($n);
        $price = array_filter([
            $e($b['pricing']) . ($b['plate'] > 0 ? ' ' . $rs($b['plate']) . ' per plate' : ''),
            $b['decoration'] ? 'Decoration ' . $rs($b['decoration']) : '',
            $b['dj'] ? 'DJ ' . $rs($b['dj']) : '',
            ...array_map(static fn(string $name): string => "$name Complementary", $b['complementary']),
        ]);
        return ($template === 'booking_updated' ? '*Booking updated*' : '*Booking details*') . "\n"
            . $e($b['customer']) . ' · ' . $e($b['status']) . "\n"
            . $e($b['hall']) . ' · ' . $b['date'] . ' · ' . $b['time'] . "\n"
            . $e($b['guests']) . ' guests · Total ' . ($b['undecided'] ? 'Not Decided' : $rs($b['total'])) . ' · Advance ' . $rs($b['advance'])
            . ($price ? "\n" . implode(' · ', $price) : '');
    }

    private static function Dm(string $token, string $user, string $text, string $pdf): void
    {
        $channel = self::Call($token, 'conversations.open', ['users' => $user])['channel']['id'];
        $upload = self::Call($token, 'files.getUploadURLExternal', ['filename' => 'Baithak-booking.pdf', 'length' => strlen($pdf)]);
        self::Http($upload['upload_url'], $pdf, ['Content-Type: application/octet-stream']);
        self::Call($token, 'files.completeUploadExternal', [
            'files' => json_encode([['id' => $upload['file_id'], 'title' => 'Baithak-booking.pdf']]),
            'channel_id' => $channel,
            'initial_comment' => $text,
        ]);
    }

    private static function Call(string $token, string $method, array $params): array
    {
        $data = json_decode(self::Http("https://slack.com/api/$method", http_build_query($params), ["Authorization: Bearer $token"]), true);
        if (empty($data['ok'])) {
            throw new RuntimeException("$method: " . ($data['error'] ?? 'no answer'));
        }
        return $data;
    }

    private static function Http(string $url, string $body, array $headers): string
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 30,
        ]);
        $raw = curl_exec($ch);
        if ($raw === false || curl_getinfo($ch, CURLINFO_RESPONSE_CODE) >= 300) {
            throw new RuntimeException('Slack did not accept the request.');
        }
        return $raw;
    }
}
