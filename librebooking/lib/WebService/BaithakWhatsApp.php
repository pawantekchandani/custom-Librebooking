<?php

/**
 * Baithak: WhatsApp messages to the customer, through Meta's WhatsApp Cloud API.
 *
 * - Each message goes to every customer number of the booking (up to 5) and to the staff numbers that the admin saves in the app.
 * - booking_details goes out on every new booking.
 * - booking_updated goes out every time an edit or a payment is saved. An "Internal Update" sends it to the staff only.
 * - The _v2 template of each is used as soon as Meta has approved it. Until then the older one goes out.
 * Both carry a PDF with all booking details, the full Notes and the photos and PDF files of the booking.
 * A new booking with files waits until the app has uploaded them. If the app stops before that,
 * Jobs/baithak_send_pending.php (a cron job) sends it.
 * A signed-in user can also send booking_details again from the booking screen.
 * "Private notes" are for staff only. They must never be added to the message or to the PDF.
 *
 * Staff with a Slack account also get the booking as a Slack DM (BaithakSlack).
 * Settings are in config/baithak_whatsapp.php on the server (never in git). Without that file nothing is sent.
 * A failed message never blocks a booking. It waits in BaithakMessageQueue and cron sends it again. Every result is one line in baithak-files/whatsapp.log.
 */
class BaithakWhatsApp
{
    /** Customer numbers per booking, with the main one. */
    private const MAX_PHONES = 5;

    /** Seconds without a file upload after which the server sends a waiting booking by itself. */
    private const PENDING_WAIT = 300;

    private static ?array $queued = null;

    private static function Settings(): ?array
    {
        $file = ROOT_DIR . 'config/baithak_whatsapp.php';
        return is_file($file) ? require $file : null;
    }

    public static function SlackToken(): string
    {
        return self::Settings()['slack_token'] ?? '';
    }

    private static function StaffFile(): string
    {
        return ROOT_DIR . 'baithak-files/whatsapp_staff.json';
    }

    /** The staff receivers, as ['name' => ..., 'phone' => ..., 'slack' => ...]. Before the first save they come from the settings file. */
    public static function Staff(): array
    {
        if (is_file(self::StaffFile())) {
            return json_decode((string)file_get_contents(self::StaffFile()), true) ?: [];
        }
        $staff = [];
        foreach (self::Settings()['staff'] ?? [] as $name => $phone) {
            $staff[] = ['name' => (string)$name, 'phone' => (string)$phone];
        }
        return $staff;
    }

    /** Replaces the staff receivers. Returns an error text, or null when saved. */
    public static function SaveStaff(array $rows): ?string
    {
        if (count($rows) > 30) {
            return 'At most 30 numbers can be saved.';
        }
        $clean = [];
        $used = [];
        foreach ($rows as $row) {
            $name = trim(preg_replace('/\s+/u', ' ', (string)($row->name ?? '')));
            $typed = trim((string)($row->phone ?? ''));
            $phone = substr(preg_replace('/\D/', '', $typed), -10);
            $slack = trim((string)($row->slack ?? ''));
            if ($name === '' || mb_strlen($name) > 60) {
                return 'Enter a name of 1 to 60 characters for each person.';
            }
            if ($typed !== '' && !preg_match('/^[6-9]\d{9}$/', $phone)) {
                return "$name: enter a 10-digit mobile number.";
            }
            if ($slack !== '' && !preg_match('/^[UW][A-Z0-9]{6,20}$/', $slack)) {
                return "$name: choose a Slack account from the list.";
            }
            if ($phone === '' && $slack === '') {
                return "$name: add a mobile number or a Slack account.";
            }
            if ($phone !== '' && isset($used[$phone])) {
                return "The number $phone is entered twice.";
            }
            if ($slack !== '' && isset($used[$slack])) {
                return "$name: this Slack account is entered twice.";
            }
            $used[$phone] = $used[$slack] = true;
            $clean[] = ['name' => $name, 'phone' => $phone, 'slack' => $slack];
        }
        $dir = dirname(self::StaffFile());
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
            file_put_contents($dir . '/.htaccess', "Require all denied\n");
        }
        if (file_put_contents(self::StaffFile(), json_encode($clean, JSON_UNESCAPED_UNICODE), LOCK_EX) === false) {
            return 'The numbers could not be saved on the server.';
        }
        return null;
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
        $others = array_filter(array_map('trim', explode(',', $f['Other phones'] ?? '')));
        return [
            'ref' => $ref,
            'customer' => ($f['Customer'] ?? '') ?: $row['title'],
            'phones' => array_slice([$f['Phone'] ?? '', ...$others], 0, self::MAX_PHONES), // the main number is first
            'event' => $f['Event'] ?? '',
            'guests' => $f['Guests'] ?? '',
            'hall' => $row['hall'],
            'date' => $start->format('D, d M y'),
            'time' => $start->format('g:i A') . ' to ' . $end->format('g:i A'),
            'status' => $advance > 0 ? 'Confirmed' : 'Tentative',
            'amount' => $amount,
            'dj' => $dj,
            'decoration' => $decoration,
            'djText' => self::AddOnText('DJ', $f['DJ'] ?? '', $dj),
            'decorationText' => self::AddOnText('Decoration', $f['Decoration'] ?? '', $decoration),
            'pricing' => $f['Pricing mode'] ?? '', // empty on bookings made before pricing modes
            'plate' => (int)($f['Per plate cost'] ?? 0),
            'undecided' => ($f['Pricing mode'] ?? '') === 'Ala Carte',
            'total' => $amount + $dj + $decoration,
            'payments' => $payments,
            'advance' => $advance,
            'notes' => $f['Notes'] ?? '',
        ];
    }

    /** How DJ or decoration is shown: its price, "Complimentary", or what the customer gets when nothing is chosen. */
    public static function AddOnText(string $key, string $line, int $price): string
    {
        return $price > 0 ? '₹' . self::Money($price) : ($line === 'Complimentary' ? $line : ($key === 'DJ' ? 'No' : 'Default'));
    }

    /** "Per person, ₹800 per plate" or "Ala Carte". Empty on bookings made before pricing modes. */
    public static function PricingText(array $b): string
    {
        return $b['pricing'] . ($b['plate'] > 0 ? ', ₹' . self::Money($b['plate']) . ' per plate' : '');
    }

    public static function TotalText(array $b): string
    {
        return $b['undecided'] ? 'Not Decided' : '₹' . self::Money($b['total']);
    }

    /** Call after a booking is created. */
    public static function Created(string $ref): void
    {
        // The app sends this header when files are still to be uploaded. It asks for the send after the upload.
        if (($_SERVER['HTTP_X_BAITHAK_SEND_LATER'] ?? '') === '1') {
            // The mark lets the server send it if the app stops before it asks.
            if (is_dir(self::PendingDir()) || mkdir(self::PendingDir(), 0750, true)) {
                touch(self::PendingDir() . $ref);
            }
            return;
        }
        self::$queued = [$ref, 'booking_details', true];
    }

    private static function PendingDir(): string
    {
        return ROOT_DIR . 'baithak-files/pending/';
    }

    /** Call after a file is uploaded. A booking that still waits for its files gets more time. */
    public static function FileAdded(string $ref): void
    {
        $mark = self::PendingDir() . basename($ref);
        if (is_file($mark)) {
            touch($mark);
        }
    }

    /** Removes the mark of a waiting booking. Only one caller gets true, so it is not sent twice. */
    private static function Claim(string $ref): bool
    {
        return @unlink(self::PendingDir() . basename($ref));
    }

    /** Sends the new bookings whose app stopped before the send. Returns how many. Runs from cron. */
    public static function SendPending(): int
    {
        $settings = self::Settings();
        $count = 0;
        foreach ($settings === null ? [] : (glob(self::PendingDir() . '*') ?: []) as $mark) {
            $ref = basename($mark);
            if ((int)@filemtime($mark) > time() - self::PENDING_WAIT || !self::Claim($ref)) {
                continue;
            }
            if (self::Load($ref) === null) {
                continue; // Cancelled in the meantime.
            }
            self::Deliver($settings, $ref, 'booking_details');
            $count++;
        }
        return $count;
    }

    /** Call after a booking is updated. */
    public static function Updated(string $ref): void
    {
        // The app sends this header for "Internal Update". The customer then gets no message.
        $toCustomer = ($_SERVER['HTTP_X_BAITHAK_INTERNAL'] ?? '') !== '1';
        self::$queued = [$ref, 'booking_updated', $toCustomer];
    }

    /** Sends the queued message. Runs after the response has gone out, so saving a booking stays fast. */
    public static function SendQueued(): void
    {
        if (self::$queued === null) {
            return;
        }
        [$ref, $template, $toCustomer] = self::$queued;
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
        set_time_limit(180);
        self::Deliver($settings, $ref, $template, $toCustomer);
    }

    /** Queues the message for every receiver and sends it, WhatsApp first, then Slack. A failure in one does not stop the others. */
    private static function Deliver(array $settings, string $ref, string $template, bool $toCustomer = true): array
    {
        $b = self::Load($ref);
        if ($b === null) {
            self::Record($ref, $template, 'FAILED Booking not found.');
            return [['name' => 'WhatsApp', 'sent' => false, 'retry' => false]];
        }
        $results = [];
        $receivers = self::Receivers($b, $template, $toCustomer, $results);
        if (($settings['slack_token'] ?? '') !== '') {
            array_push($receivers, ...BaithakSlack::Receivers(self::Staff()));
        }
        return array_merge($results, self::SendFiles($settings, $b, BaithakMessageQueue::Add($ref, $template, $receivers)));
    }

    /** Sends the queued messages that failed earlier or were never tried. Returns how many it tried. Runs from cron. */
    public static function RetryFailed(): int
    {
        $settings = self::Settings();
        $count = 0;
        foreach ($settings === null ? [] : BaithakMessageQueue::Due() as $ref => $files) {
            $b = self::Load((string)$ref);
            if ($b === null) {
                BaithakMessageQueue::Drop($files); // Cancelled in the meantime.
                continue;
            }
            $count += count(self::SendFiles($settings, $b, $files));
        }
        return $count;
    }

    /** Sends booking_details now. Returns one ['name' => ..., 'sent' => bool, 'retry' => bool] for each receiver. */
    public static function SendNow(string $ref): array
    {
        $settings = self::Settings();
        if ($settings === null) {
            throw new RuntimeException('WhatsApp is not set up on the server.');
        }
        ignore_user_abort(true);
        set_time_limit(180);
        self::Claim($ref);
        return self::Deliver($settings, $ref, 'booking_details');
    }

    /** The WhatsApp receivers. A number that is not valid goes to $results and is not tried again. */
    private static function Receivers(array $b, string $template, bool $toCustomer, array &$results): array
    {
        // Keyed by number, so a number gets only one copy. The customer is first.
        $receivers = [];
        $customers = [];
        foreach ($toCustomer ? $b['phones'] : [] as $i => $number) {
            $customers[] = ['name' => $i === 0 ? 'customer' : 'customer number ' . ($i + 1), 'phone' => $number];
        }
        foreach (array_merge($customers, self::Staff()) as $i => $person) {
            ['name' => $name, 'phone' => $number] = $person;
            if ($number === '' && $i >= count($customers)) {
                continue; // Staff with Slack only.
            }
            $phone = substr(preg_replace('/\D/', '', (string)$number), -10);
            if (preg_match('/^[6-9]\d{9}$/', $phone)) {
                $receivers[$phone] ??= ['kind' => 'whatsapp', 'to' => $phone, 'name' => $name];
            } else {
                self::Record($b['ref'], $template, "FAILED $name: No valid mobile number.");
                $results[] = ['name' => $name, 'sent' => false, 'retry' => false];
            }
        }
        return array_values($receivers);
    }

    /** Sends queued messages of one booking. They share one PDF and one upload of it to Meta. */
    private static function SendFiles(array $settings, array $b, array $files): array
    {
        // Makes a value once. If that fails, every message that needs it fails with the same error, without a new wait.
        $once = static function (callable $make): callable {
            $value = $error = null;
            return static function () use ($make, &$value, &$error) {
                if ($error !== null) {
                    throw $error;
                }
                try {
                    return $value ??= $make();
                } catch (Throwable $e) {
                    throw $error = $e;
                }
            };
        };
        $pdf = $once(static fn(): string => self::Pdf($b));
        $media = $once(static fn(): string => self::UploadPdf($settings, $pdf()));
        $priced = true; // the _v2 templates also have the pricing, decoration and DJ
        $results = [];
        foreach ($files as $file) {
            $result = BaithakMessageQueue::Send($file, static function (array $entry) use ($settings, $b, $pdf, $media, &$priced): string {
                if ($entry['kind'] === 'slack') {
                    BaithakSlack::Send($settings['slack_token'] ?? '', $entry['to'], $b, $entry['template'], $pdf());
                    return '';
                }
                return self::SendTemplate($settings, $b, $entry, $media(), $priced);
            });
            if ($result !== null) {
                $results[] = $result;
            }
        }
        return $results;
    }

    /** Uploads the PDF to Meta. Returns its media ID. */
    private static function UploadPdf(array $settings, string $bytes): string
    {
        $pdf = tempnam(sys_get_temp_dir(), 'bkpdf');
        try {
            file_put_contents($pdf, $bytes);
            return (string)self::Call($settings, 'media', [
                'messaging_product' => 'whatsapp',
                'type' => 'application/pdf',
                'file' => new CURLFile($pdf, 'application/pdf', 'Baithak-booking.pdf'),
            ])['id'];
        } finally {
            unlink($pdf);
        }
    }

    /** Sends one WhatsApp message. Returns its ID. */
    private static function SendTemplate(array $settings, array $b, array $entry, string $media, bool &$priced): string
    {
        $text = static fn(string $v): array => ['type' => 'text', 'text' => $v === '' ? '-' : $v];
        $message = static fn(string $name, array $values): string => json_encode([
            'messaging_product' => 'whatsapp',
            'to' => '91' . $entry['to'],
            'type' => 'template',
            'template' => [
                'name' => $name,
                'language' => ['code' => 'en'],
                'components' => [
                    ['type' => 'header', 'parameters' => [['type' => 'document', 'document' => ['id' => $media, 'filename' => 'Baithak-booking.pdf']]]],
                    ['type' => 'body', 'parameters' => array_map($text, $values)],
                ],
            ],
        ], JSON_THROW_ON_ERROR);
        $sent = null;
        if ($priced) {
            try {
                $sent = self::Call($settings, 'messages', $message($entry['template'] . '_v2', self::BodyValues($b, true)));
            } catch (RuntimeException $e) {
                // 132001: Meta has not approved the _v2 template (yet). Then the older one goes out.
                if (!str_contains($e->getMessage(), ' 132001 ')) {
                    throw $e;
                }
                $priced = false;
            }
        }
        $sent ??= self::Call($settings, 'messages', $message($entry['template'], self::BodyValues($b, false)));
        return (string)($sent['messages'][0]['id'] ?? '');
    }

    /** The values {{1}}, {{2}}... of the templates: 11 for _v2, 8 for the older ones. Meta refuses line breaks, tabs and long runs of spaces in them. */
    private static function BodyValues(array $b, bool $priced): array
    {
        $values = [
            mb_substr($b['customer'], 0, 60), $b['status'], $b['hall'], $b['date'], $b['time'], $b['guests'],
            // The older templates have a fixed ₹ before the total.
            ...($priced ? [self::PricingText($b), $b['decorationText'], $b['djText'], self::TotalText($b)] : [$b['undecided'] ? 'Not Decided' : self::Money($b['total'])]),
            self::AdvanceText($b),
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
        return $d ? $d->format('d M y') : $date;
    }

    /** 125000 becomes 1,25,000. */
    public static function Money(int $n): string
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

    public static function Record(string $ref, string $template, string $result): void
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

        $details = $row('Status', '<b>' . $b['status'] . '</b>') . $row('Customer', $h($b['customer'])) . $row('Mobile', $h(implode(', ', $b['phones'])))
            . $row('Event', $h($b['event'])) . $row('Hall', $h($b['hall'])) . $row('Date', $b['date']) . $row('Time', $b['time'])
            . $row('Guests', $h($b['guests']));
        $money = $b['pricing'] === '' ? '' : $row('Pricing mode', $h($b['pricing']));
        $money .= $b['plate'] > 0 ? $row('Per plate cost', $rs($b['plate'])) : '';
        if ($b['plate'] > 0) {
            $money .= $row('Booking amount', $h($b['guests']) . ' guests × ' . $rs($b['plate']) . ' = ' . $rs($b['amount']));
        } elseif (($b['dj'] || $b['decoration']) && !$b['undecided']) {
            $money .= $row('Booking amount', $rs($b['amount']));
        }
        $money .= $row('Decoration', $b['decorationText']) . $row('DJ', $b['djText']);
        $money .= $row('Total amount', '<b>' . self::TotalText($b) . '</b>');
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
        self::Attach($mpdf, BaithakFiles::Attached($b['ref']));
        return $mpdf->Output('', \Mpdf\Output\Destination::STRING_RETURN);
    }

    /** Adds photos and PDF files as extra pages. Other file types cannot go into a PDF, so their names are listed. */
    private static function Attach(\Mpdf\Mpdf $mpdf, array $files): void
    {
        $left = [];
        foreach ($files as $i => $file) {
            try {
                if ($file['extension'] === 'pdf') {
                    $pages = $mpdf->setSourceFile($file['path']);
                    for ($p = 1; $p <= $pages; $p++) {
                        $page = $mpdf->importPage($p);
                        $size = $mpdf->getTemplateSize($page);
                        $mpdf->AddPageByArray(['orientation' => 'P', 'sheet-size' => [$size['width'], $size['height']]]);
                        $mpdf->useTemplate($page, 0, 0, $size['width'], $size['height']);
                    }
                    continue;
                }
                $image = in_array($file['extension'], ['jpg', 'jpeg', 'png', 'webp'], true) ? self::Photo($file['path']) : null;
                if ($image !== null) {
                    $mpdf->imageVars["file$i"] = $image;
                    $mpdf->AddPageByArray(['orientation' => 'P', 'sheet-size' => 'A4']);
                    $mpdf->WriteHTML('<h2>' . htmlspecialchars($file['name'], ENT_QUOTES, 'UTF-8') . '</h2>'
                        . '<img src="var:file' . $i . '" style="max-width: 174mm; max-height: 240mm;">');
                    continue;
                }
            } catch (Throwable $e) {
                error_log('Baithak WhatsApp PDF: ' . $e->getMessage());
            }
            $left[] = htmlspecialchars($file['name'], ENT_QUOTES, 'UTF-8');
        }
        if ($left) {
            $mpdf->AddPageByArray(['orientation' => 'P', 'sheet-size' => 'A4']);
            $mpdf->WriteHTML('<h2>Files not shown in this PDF</h2><p>' . implode('<br>', $left) . '</p>');
        }
    }

    /** A photo as an upright JPEG of at most 1600 pixels, or null when it cannot be read. */
    private static function Photo(string $path): ?string
    {
        $src = @imagecreatefromstring((string)file_get_contents($path));
        if ($src === false) {
            return null;
        }
        $turn = function_exists('exif_read_data') ? [3 => 180, 6 => -90, 8 => 90][@exif_read_data($path)['Orientation'] ?? 0] ?? 0 : 0;
        if ($turn) {
            $src = imagerotate($src, $turn, 0);
        }
        $w = imagesx($src);
        $h = imagesy($src);
        $scale = min(1, 1600 / max($w, $h));
        $out = imagecreatetruecolor((int)round($w * $scale), (int)round($h * $scale));
        imagefill($out, 0, 0, imagecolorallocate($out, 255, 255, 255));
        imagecopyresampled($out, $src, 0, 0, 0, 0, imagesx($out), imagesy($out), $w, $h);
        ob_start();
        imagejpeg($out, null, 82);
        return ob_get_clean();
    }
}

class BaithakWhatsAppResponse extends RestResponse
{
    public function __construct(public array $results = [])
    {
    }
}

class BaithakStaffNumbersResponse extends RestResponse
{
    public function __construct(public array $staff = [])
    {
    }
}

class BaithakSlackMembersResponse extends RestResponse
{
    public function __construct(public array $members = [])
    {
    }
}

class BaithakStaffNumbersWebService
{
    public function __construct(private readonly IRestServer $server)
    {
    }

    public function SlackMembers()
    {
        $members = [];
        try {
            $members = BaithakSlack::Members(BaithakWhatsApp::SlackToken());
        } catch (Throwable $e) {
            error_log('Baithak Slack: ' . $e->getMessage());
        }
        $this->server->WriteResponse(new BaithakSlackMembersResponse($members));
    }

    public function Get()
    {
        $this->server->WriteResponse(new BaithakStaffNumbersResponse(BaithakWhatsApp::Staff()));
    }

    public function Save()
    {
        $request = $this->server->GetRequest();
        if (!is_array($request->staff ?? null)) {
            $this->server->WriteResponse(new FailedResponse(['No list of numbers was received.']), RestResponse::BAD_REQUEST_CODE);
            return;
        }
        $error = BaithakWhatsApp::SaveStaff($request->staff);
        if ($error !== null) {
            $this->server->WriteResponse(new FailedResponse([$error]), RestResponse::BAD_REQUEST_CODE);
            return;
        }
        $this->Get();
    }
}

class BaithakWhatsAppWebService
{
    public function __construct(private readonly IRestServer $server)
    {
    }

    public function Send($referenceNumber)
    {
        if (BaithakWhatsApp::Load((string)$referenceNumber) === null) {
            $this->server->WriteResponse(new FailedResponse(['This booking was not found.']), RestResponse::NOT_FOUND_CODE);
            return;
        }
        try {
            $this->server->WriteResponse(new BaithakWhatsAppResponse(BaithakWhatsApp::SendNow((string)$referenceNumber)));
        } catch (Throwable $e) {
            error_log('Baithak WhatsApp: ' . $e->getMessage());
            $this->server->WriteResponse(new FailedResponse(['The WhatsApp message could not be sent.']), RestResponse::SERVER_ERROR);
        }
    }
}
