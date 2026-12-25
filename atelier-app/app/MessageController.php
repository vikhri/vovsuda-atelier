<?php

namespace App;

use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * «Заметки и фото» заказа: лента администратора и мастера. Клиенту, в письма и в RetailCRM не попадает.
 * Кто видит заказ, тот видит и ленту, см. Orders::for. Открытая карточка запрашивает её отдельно от рабочего места.
 */
class MessageController
{
    public function index(Request $request, int $id): JsonResponse
    {
        self::order($request, $id);
        return self::feed($request, $id);
    }

    public function store(Request $request, int $id): JsonResponse
    {
        $order = self::order($request, $id);
        if (is_string($text = $request->input('text'))) {
            $request->merge(['text' => str_replace("\r\n", "\n", $text)]); // Форма с файлами отправляет перевод строки двумя символами.
        }
        $data = $request->validate([
            'uuid' => 'required|uuid',
            'text' => 'required_without:files|nullable|string|max:2000',
        ] + Files::rules(Files::IMAGES));
        $sent = fn () => DB::table('order_messages')->where('uuid', $data['uuid'])
            ->where('order_id', $id)->where('created_by', $request->user()->id)->exists();
        if ($sent()) {
            return self::feed($request, $id); // Повтор той же отправки.
        }

        $stored = [];
        try {
            DB::transaction(function () use ($request, $data, $order, &$stored) {
                $message = DB::table('order_messages')->insertGetId([
                    'order_id' => $order->id, 'uuid' => $data['uuid'], 'text' => $data['text'] ?? null,
                    'created_by' => $request->user()->id, 'created_at' => now(),
                ]);
                foreach ($request->file('files', []) as $file) {
                    $saved = Files::save($file, 'orders/'.$order->uuid);
                    $stored[] = $saved['path'];
                    DB::table('order_message_files')->insert($saved + ['message_id' => $message, 'created_at' => now()]);
                }
                Bell::add('message', $order->id, null, $request->user()->id);
            });
        } catch (\Throwable $e) {
            Files::delete($stored);
            if (!$e instanceof UniqueConstraintViolationException) {
                throw $e;
            }
            // Параллельный повтор с тем же ключом уже сохранил сообщение. Чужой ключ не подходит.
            if (!$sent()) {
                Orders::reject('uuid', 'Обновите страницу и отправьте ещё раз');
            }
        }
        return self::feed($request, $id);
    }

    /** Удалить можно только своё: на его месте остаётся отметка, текст и файлы стираются. */
    public function delete(Request $request, int $id, int $message): JsonResponse
    {
        self::order($request, $id);
        $paths = DB::transaction(function () use ($request, $id, $message) {
            $row = DB::table('order_messages')->where('order_id', $id)->lockForUpdate()->find($message);
            abort_unless($row, 404);
            abort_unless($row->created_by === $request->user()->id, 403);
            $files = DB::table('order_message_files')->where('message_id', $message);
            $paths = $files->pluck('path')->all();
            $files->delete();
            DB::table('order_messages')->where('id', $message)->whereNull('deleted_at')->update(['text' => null, 'deleted_at' => now()]);
            return $paths;
        });
        Files::delete($paths);
        return self::feed($request, $id);
    }

    public function file(Request $request, int $id, int $file): StreamedResponse
    {
        self::order($request, $id);
        $row = DB::table('order_message_files')
            ->join('order_messages', 'order_messages.id', '=', 'order_message_files.message_id')
            ->where('order_message_files.id', $file)->where('order_messages.order_id', $id)
            ->first(['order_message_files.path', 'order_message_files.name', 'order_message_files.mime']);
        abort_unless($row, 404);
        return Files::send($row);
    }

    private static function order(Request $request, int $id): object
    {
        return Orders::for($request->user())->where('id', $id)->first(['id', 'uuid']) ?? abort(404);
    }

    private static function feed(Request $request, int $id): JsonResponse
    {
        $rows = DB::table('order_messages')->join('employees', 'employees.id', '=', 'order_messages.created_by')
            ->where('order_id', $id)->orderBy('order_messages.id')
            ->get(['order_messages.*', 'employees.name', 'employees.email']);
        $files = DB::table('order_message_files')->whereIn('message_id', $rows->pluck('id'))
            ->orderBy('id')->get(['id', 'message_id', 'name'])->groupBy('message_id');

        return response()->json(['messages' => $rows->map(fn ($row) => [
            'id' => $row->id, 'text' => $row->text, 'deleted' => $row->deleted_at !== null,
            'author' => $row->name ?: $row->email, 'created_at' => $row->created_at,
            // Ключ отправки нужен только автору: по нему страница узнаёт, что сообщение дошло, хотя ответ потерялся.
            'mine' => $mine = $row->created_by === $request->user()->id, 'uuid' => $mine ? $row->uuid : null,
            'files' => $files->get($row->id, collect())->map(fn ($file) => [
                'name' => $file->name, 'image' => true, 'url' => '/atelier/orders/'.$id.'/messages/files/'.$file->id,
            ])->values(),
        ])])->header('Cache-Control', 'private, no-store');
    }
}
