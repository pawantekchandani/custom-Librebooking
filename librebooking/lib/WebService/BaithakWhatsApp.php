<?php

/**
 * Baithak: WhatsApp messages to the customer, through Meta's WhatsApp Cloud API.
 *
 * - booking_details goes out on every new booking.
 * - booking_updated goes out when the hall, date, time, status or anything related to money changes.
 * Both carry a PDF with all booking details and the full Notes.
 * "Private notes" are for staff only. They must never be added to the message or to the PDF.
 *
 * Settings are in config/baithak_whatsapp.php on the server (never in git). Without that file nothing is sent.
 * A failed message never blocks a booking. Every result is one line in baithak-files/whatsapp.log.
 */
class BaithakWhatsApp
{
    private static ?array $queued = null;

    private static function Settings(): ?array
    {
        $file = ROOT_DIR . 'config/baithak_whatsapp.php';
        return is_file($file) ? require $file : null;
    }

    /** The stored booking with everything the message needs, or null. */
    public static function Load(string $ref): ?array
    {
        $c = new AdHocCommand(
            'SELECT s.description, s.title, i.start_date, i.end_date, r.name AS hall
             FROM `reservation_instances` i JOIN `reservation_series` s ON s.series_id = i.series_id
             JOIN `reservation_resources` rr ON rr.series_id = s.series_id
             JOIN `resources` r ON r.resource_id = rr.resource_id
             WHERE i.reference_number = @ref AND s.status_id IN (1, 3) LIMIT 1'
        );
        $c->AddParameter(new Parameter('@ref', $ref));
        $reader = ServiceLocator::GetDatabase()->Query($c);
        $row = $reader->GetRow();
        $reader->Free();
        return $row ? self::Details($ref, $row) : null;
    }

    private static function Details(string $ref, array $row): array
    {
        [$paymentLines, , $other, $advance] = BaithakBookingRules::Parse($row['description']);
        $f = [];
        foreach ($other as $line) {
            [$key, $value] = array_pad(explode(':', $line, 2), 2, '');
            $f[trim($key)] = trim($value);
        }
        $addOn = static function (string $key) use ($f): int {
            [$word, $price] = array_pad(array_map('trim', explode('|', $f[$key] ?? '')), 2, '');
            return $word === 'Yes' ? (int)$price : 0;
        };
        $payments = [];
        foreach ($paymentLines as $line) {
            $p = array_map('trim', explode('|', substr($line, 8)));
            $payments[] = ['date' => $p[0], 'amount' => (int)preg_replace('/\D/', '', $p[1] ?? ''), 'mode' => $p[3] ?? ''];
        }
        $local = new DateTimeZone('Asia/Kolkata');
        $start = (new DateTime($row['start_date'], new DateTimeZone('UTC')))->setTimezone($local);
        $end = (new DateTime($row['end_date'], new DateTimeZone('UTC')))->setTimezone($local);
        $amount = (int)($f['Amount'] ?? 0);
        $dj = $addOn('DJ');
        $decoration = $addOn('Decoration');
        return [
            'ref' => $ref,
            'customer' => ($f['Customer'] ?? '') ?: $row['title'],
            'phone' => $f['Phone'] ?? '',
            'event' => $f['Event'] ?? '',
            'guests' => $f['Guests'] ?? '',
            'hall' => $row['hall'],
            'date' => $start->format('D, j M Y'),
            'time' => $start->format('g:i A') . ' to ' . $end->format('g:i A'),
            'status' => $advance > 0 ? 'Confirmed' : 'Tentative',
            'amount' => $amount,
            'dj' => $dj,
            'decoration' => $decoration,
            'total' => $amount + $dj + $decoration,
            'payments' => $payments,
            'advance' => $advance,
            'notes' => $f['Notes'] ?? '',
        ];
    }

    /** Call after a booking is created. */
    public static function Created(string $ref): void
    {
        self::$queued = [$ref, 'booking_details'];
    }

    /** Call after a booking is updated, with Load() from before the update. */
    public static function Updated(string $ref, ?array $before): void
    {
        $after = self::Load($ref);
        if ($before === null || $after === null) {
            return;
        }
        foreach (['hall', 'date', 'time', 'status', 'amount', 'dj', 'decoration', 'payments'] as $key) {
            if ($before[$key] !== $after[$key]) {
                self::$queued = [$ref, 'booking_updated'];
                return;
            }
        }
    }

    /** Sends the queued message. Runs after the response has gone out, so saving a booking stays fast. */
    public static function SendQueued(): void
    {
        if (self::$queued === null) {
            return;
        }
        [$ref, $template] = self::$queued;
        self::$queued = null;
        $settings = self::Settings();
        if ($settings === null) {
            return;
        }
        if (function_exists('litespeed_finish_request')) {
            litespeed_finish_request();
        } elseif (function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        }
        ignore_user_abort(true);
        try {
            self::Record($ref, $template, 'sent ' . self::Send($settings, self::Load($ref), $template));
        } catch (Throwable $e) {
            self::Record($ref, $template, 'FAILED ' . $e->getMessage());
        }
    }

    private static function Send(array $settings, ?array $b, string $template): string
    {
        if ($b === null) {
            throw new RuntimeException('Booking not found.');
        }
        $phone = substr(preg_replace('/\D/', '', $b['phone']), -10);
        if (!preg_match('/^[6-9]\d{9}$/', $phone)) {
            throw new RuntimeException('No valid mobile number.');
        }
        $pdf = tempnam(sys_get_temp_dir(), 'bkpdf');
        try {
            file_put_contents($pdf, self::Pdf($b));
            $media = self::Call($settings, 'media', [
                'messaging_product' => 'whatsapp',
                'type' => 'application/pdf',
                'file' => new CURLFile($pdf, 'application/pdf', 'Baithak-booking.pdf'),
            ]);
        } finally {
            unlink($pdf);
        }
        $text = static fn(string $v): array => ['type' => 'text', 'text' => $v === '' ? '-' : $v];
        $sent = self::Call($settings, 'messages', json_encode([
            'messaging_product' => 'whatsapp',
            'to' => '91' . $phone,
            'type' => 'template',
            'template' => [
                'name' => $template,
                'language' => ['code' => 'en'],
                'components' => [
                    ['type' => 'header', 'parameters' => [['type' => 'document', 'document' => ['id' => $media['id'], 'filename' => 'Baithak-booking.pdf']]]],
                    ['type' => 'body', 'parameters' => array_map($text, self::BodyValues($b))],
                ],
            ],
        ], JSON_THROW_ON_ERROR));
        return (string)($sent['messages'][0]['id'] ?? '');
    }

    /** The values {{1}} to {{8}} of both templates. Meta refuses line breaks, tabs and long runs of spaces in them. */
    private static function BodyValues(array $b): array
    {
        $values = [
            mb_substr($b['customer'], 0, 60), $b['status'], $b['hall'], $b['date'], $b['time'], $b['guests'],
            self::Money($b['total']), self::AdvanceText($b),
        ];
        return array_map(static fn($v) => trim(preg_replace('/\s+/u', ' ', (string)$v)), $values);
    }

    private static function AdvanceText(array $b): string
    {
        if ($b['advance'] <= 0) {
            return 'None yet';
        }
        $parts = [];
        foreach ($b['payments'] as $p) {
            $parts[] = '₹' . self::Money($p['amount']) . ($p['date'] ? ' on ' . self::Day($p['date']) : '');
        }
        $total = '₹' . self::Money($b['advance']);
        // The PDF always lists every payment. Meta limits the length of the message text.
        if (!$parts || count($parts) > 8) {
            return $total . ($parts ? ' in ' . count($parts) . ' payments (dates are in the PDF)' : '');
        }
        return implode(', ', $parts) . (count($parts) > 1 ? " (total $total)" : '');
    }

    private static function Day(string $date): string
    {
        $d = DateTime::createFromFormat('!Y-m-d', $date);
        return $d ? $d->format('j M Y') : $date;
    }

    /** 125000 becomes 1,25,000. */
    private static function Money(int $n): string
    {
        return preg_replace('/(?<=\d)(?=(\d\d)+\d$)/', ',', (string)$n);
    }

    private static function Call(array $settings, string $path, array|string $body): array
    {
        $ch = curl_init(rtrim($settings['api'] ?? 'https://graph.facebook.com/v25.0', '/') . '/' . $settings['phone_number_id'] . '/' . $path);
        $headers = ['Authorization: Bearer ' . $settings['token']];
        if (is_string($body)) {
            $headers[] = 'Content-Type: application/json';
        }
        curl_setopt_array($ch, [
            CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 30,
        ]);
        $raw = curl_exec($ch);
        if ($raw === false) {
            throw new RuntimeException("$path: " . curl_error($ch));
        }
        $code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $data = json_decode($raw, true);
        if ($code >= 300 || !is_array($data)) {
            $e = $data['error'] ?? [];
            throw new RuntimeException("$path: HTTP $code " . ($e['code'] ?? '') . ' ' . ($e['message'] ?? '') . ' ' . ($e['error_data']['details'] ?? ''));
        }
        return $data;
    }

    private static function Record(string $ref, string $template, string $result): void
    {
        $dir = ROOT_DIR . 'baithak-files';
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
            file_put_contents($dir . '/.htaccess', "Require all denied\n");
        }
        $line = gmdate('Y-m-d H:i:s') . " UTC | $ref | $template | " . preg_replace('/\s+/', ' ', $result) . "\n";
        file_put_contents($dir . '/whatsapp.log', $line, FILE_APPEND | LOCK_EX);
    }

    public static function Pdf(array $b): string
    {
        require_once ROOT_DIR . 'lib/BaithakPdf/vendor/autoload.php';
        $tmp = sys_get_temp_dir() . '/baithak-mpdf';
        if (!is_dir($tmp)) {
            mkdir($tmp, 0700, true);
        }
        $h = static fn($v): string => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $rs = static fn(int $n): string => '₹' . self::Money($n);
        $row = static fn(string $k, string $v): string => "<tr><td class=\"k\">$k</td><td>$v</td></tr>";

        $details = $row('Status', '<b>' . $b['status'] . '</b>') . $row('Customer', $h($b['customer'])) . $row('Mobile', $h($b['phone']))
            . $row('Event', $h($b['event'])) . $row('Hall', $h($b['hall'])) . $row('Date', $b['date']) . $row('Time', $b['time'])
            . $row('Guests', $h($b['guests']));
        $money = '';
        if ($b['dj'] || $b['decoration']) {
            $money .= $row('Booking amount', $rs($b['amount']));
            $money .= $b['dj'] ? $row('DJ', $rs($b['dj'])) : '';
            $money .= $b['decoration'] ? $row('Decoration', $rs($b['decoration'])) : '';
        }
        $money .= $row('Total amount', '<b>' . $rs($b['total']) . '</b>');
        $money .= $row('Advance paid', $b['advance'] > 0 ? '<b>' . $rs($b['advance']) . '</b>' : 'None yet');

        $payments = '';
        foreach ($b['payments'] as $p) {
            $payments .= '<tr><td>' . $h(self::Day($p['date'])) . '</td><td>' . $h($p['mode']) . '</td><td class="r">' . $rs($p['amount']) . '</td></tr>';
        }
        if ($payments !== '') {
            $payments = "<h2>Payments received</h2><table class=\"p\"><tr><th>Date</th><th>Mode</th><th class=\"r\">Amount</th></tr>$payments</table>";
        }
        // The app stores the line breaks of the notes as " / ".
        $notes = $b['notes'] === '' ? '' : '<h2>Notes</h2><p>' . str_replace(' / ', '<br>', $h($b['notes'])) . '</p>';

        $html = '<style>
            body { font-family: dejavusans; font-size: 10pt; color: #222; }
            h1 { font-size: 16pt; margin: 0 0 1mm; } h2 { font-size: 11.5pt; margin: 6mm 0 2mm; }
            table { width: 100%; border-collapse: collapse; } td, th { padding: 2mm; border-bottom: 0.2mm solid #ddd; text-align: left; vertical-align: top; }
            .k { width: 42mm; color: #666; } .r { text-align: right; } p { line-height: 1.5; margin: 0; }
            </style><h1>Baithak Restaurant &amp; Banquet</h1><div>Booking details</div>'
            . "<h2>Booking</h2><table>$details</table><h2>Amount</h2><table>$money</table>$payments$notes";

        $mpdf = new \Mpdf\Mpdf([
            'tempDir' => $tmp, 'default_font' => 'dejavusans', 'format' => 'A4', 'margin_left' => 18, 'margin_right' => 18, 'margin_top' => 18, 'margin_bottom' => 18,
            'autoScriptToLang' => true, 'autoLangToFont' => true, // Hindi names and notes
        ]);
        $mpdf->SetTitle('Baithak booking');
        $mpdf->WriteHTML($html);
        return $mpdf->Output('', \Mpdf\Output\Destination::STRING_RETURN);
    }
}
