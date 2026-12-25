<?php

namespace App;

use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\StreamedResponse;

/** Вложения заявок и сообщений к заказу: проверка, закрытый диск под случайными именами, выдача. Права проверяет вызывающая сторона. */
final class Files
{
    public const IMAGES = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'];
    public const PDF = ['application/pdf' => 'pdf'];
    /** В одной отправке. Для сообщений те же числа — в resources/OrderFeed.vue. */
    public const MAX = 5;
    public const MAX_KB = 10240;

    /** Правила для поля files. Тип проверяется и по расширению, и по содержимому файла. */
    public static function rules(array $types): array
    {
        return [
            'files' => 'nullable|array|max:'.self::MAX,
            'files.*' => ['file', 'max:'.self::MAX_KB, 'mimes:jpeg,'.implode(',', $types), 'mimetypes:'.implode(',', array_keys($types))],
        ];
    }

    /** @return array{path:string,name:string,mime:string,size:int} */
    public static function save(UploadedFile $file, string $folder): array
    {
        $mime = $file->getMimeType();
        $ext = (self::IMAGES + self::PDF)[$mime];
        $path = $file->storeAs($folder, Str::random(32).'.'.$ext, 'local');
        return [
            'path' => $path ?: throw new \RuntimeException('Файл не сохранился на диск'),
            'name' => self::safeName($file->getClientOriginalName(), $ext), 'mime' => $mime, 'size' => $file->getSize(),
        ];
    }

    /** @param list<string> $paths */
    public static function delete(array $paths): void
    {
        Storage::disk('local')->delete($paths);
    }

    /** Файл в ответе: тип известен заранее, страница из него не исполняется и не кешируется. */
    public static function send(object $row): StreamedResponse
    {
        return Storage::disk('local')->response($row->path, $row->name, [
            'Content-Type' => $row->mime,
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => 'sandbox; default-src \'none\'; img-src \'self\'; style-src \'unsafe-inline\'',
            'Cache-Control' => 'private, no-store',
        ], $row->mime === 'application/pdf' ? 'attachment' : 'inline');
    }

    /** Имя файла для показа: без пути и управляющих символов, с расширением по типу. */
    private static function safeName(string $name, string $ext): string
    {
        $base = trim(preg_replace('/[^\pL\pN ._()-]+/u', '_', pathinfo($name, PATHINFO_FILENAME)), ' ._');
        return mb_substr($base !== '' ? $base : 'file', 0, 100).'.'.$ext;
    }
}
