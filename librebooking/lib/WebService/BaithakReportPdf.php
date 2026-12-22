<?php

/**
 * Baithak: makes the PDF of the booking report from the columns and rows the admin chose in the app.
 * The PDF is made here and not in the browser, because it needs the fonts for ₹ and Hindi.
 * The route is admin-only. Supervisors are stopped in Web/Services/index.php.
 */
class BaithakReportPdfWebService
{
    private const MAX_ROWS = 3000;

    public function __construct(private readonly IRestServer $server)
    {
    }

    public function Create()
    {
        // The report comes as a form upload (field "report"), because the server refuses large JSON bodies.
        $upload = $_FILES['report'] ?? null;
        $ok = is_array($upload) && ($upload['error'] ?? null) === UPLOAD_ERR_OK;
        $report = $ok ? json_decode((string)file_get_contents($upload['tmp_name']), true) : null;
        $columns = $report['columns'] ?? null;
        $rows = $report['rows'] ?? null;
        if (!is_array($columns) || !$columns || !is_array($rows)) {
            $this->server->WriteResponse(new FailedResponse(['The report could not be read.']), RestResponse::BAD_REQUEST_CODE);
            return;
        }
        if (count($rows) > self::MAX_ROWS) {
            $this->server->WriteResponse(new FailedResponse(['A PDF can have at most ' . self::MAX_ROWS . ' bookings. Choose fewer dates, or download Excel or CSV.']), RestResponse::BAD_REQUEST_CODE);
            return;
        }
        $pdf = self::Pdf((string)($report['subtitle'] ?? ''), $columns, $rows);
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        header('Content-Type: application/pdf');
        header('Content-Length: ' . strlen($pdf));
        header('Cache-Control: private, no-store');
        echo $pdf;
        exit;
    }

    private static function Pdf(string $subtitle, array $columns, array $rows): string
    {
        require_once ROOT_DIR . 'lib/BaithakPdf/vendor/autoload.php';
        set_time_limit(120);
        ini_set('memory_limit', '512M');
        ini_set('pcre.backtrack_limit', '20000000');
        $tmp = sys_get_temp_dir() . '/baithak-mpdf';
        if (!is_dir($tmp)) {
            mkdir($tmp, 0700, true);
        }
        $h = static fn($v): string => htmlspecialchars(is_scalar($v) ? (string)$v : '', ENT_QUOTES, 'UTF-8');
        // Long text (notes, payment details) gets a full-width line below its booking. If only long columns are chosen, they are normal columns.
        $short = array_filter($columns, static fn($c) => empty($c['long']));
        $long = $short ? array_diff_key($columns, $short) : [];
        $short = $short ?: $columns;
        $span = count($short);

        $head = '';
        foreach ($short as $c) {
            $head .= '<th' . (empty($c['number']) ? '' : ' class="r"') . '>' . $h($c['label'] ?? '') . '</th>';
        }
        $body = '';
        foreach ($rows as $row) {
            $body .= '<tr>';
            foreach ($short as $i => $c) {
                $body .= '<td class="m' . (empty($c['number']) ? '' : ' r') . '">' . $h($row[$i] ?? '') . '</td>';
            }
            $body .= '</tr>';
            foreach ($long as $i => $c) {
                if (($row[$i] ?? '') !== '') {
                    $body .= "<tr><td class=\"l\" colspan=\"$span\"><b>" . $h($c['label'] ?? '') . ':</b> ' . $h($row[$i]) . '</td></tr>';
                }
            }
        }
        $size = $span > 14 ? 6.5 : ($span > 10 ? 7.5 : 9);
        $html = "<style>
            body { font-family: dejavusans; font-size: {$size}pt; color: #222; }
            h1 { font-size: 15pt; margin: 0 0 1mm; } .s { font-size: 9pt; color: #666; margin-bottom: 4mm; }
            table { width: 100%; border-collapse: collapse; } th, td { padding: 1.4mm; text-align: left; vertical-align: top; }
            th { background-color: #f3ece4; border-bottom: 0.3mm solid #999; } .m { border-top: 0.2mm solid #ccc; } .l { color: #444; } .r { text-align: right; }
            </style><h1>Baithak Restaurant &amp; Banquet: Booking report</h1><div class=\"s\">" . $h($subtitle) . "</div>"
            . "<table><thead><tr>$head</tr></thead><tbody>$body</tbody></table>";

        $mpdf = new \Mpdf\Mpdf([
            'tempDir' => $tmp, 'default_font' => 'dejavusans', 'format' => 'A4-L',
            'margin_left' => 10, 'margin_right' => 10, 'margin_top' => 10, 'margin_bottom' => 14,
            'autoScriptToLang' => true, 'autoLangToFont' => true,
        ]);
        $mpdf->SetTitle('Baithak booking report');
        $mpdf->SetHTMLFooter('<div style="text-align:right;font-size:8pt;color:#666">Page {PAGENO} of {nbpg}</div>');
        $mpdf->WriteHTML($html);
        return $mpdf->Output('', \Mpdf\Output\Destination::STRING_RETURN);
    }
}
