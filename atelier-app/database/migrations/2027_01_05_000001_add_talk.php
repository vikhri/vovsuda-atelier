<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Введённое на согласовании, см. app/Talk.php. До передачи в работу у нового заказа срока может не быть.
        Schema::table('order_requests', fn (Blueprint $table) => $table->text('draft')->nullable());
        Schema::table('orders', function (Blueprint $table) {
            $table->text('draft')->nullable();
            $table->date('due')->nullable()->change();
        });
    }

    /** Прежняя программа не знает заказа на согласовании: вернувшийся встаёт в прежнюю стадию, новый становится отменённым. */
    public function down(): void
    {
        foreach (DB::table('orders')->where('stage', 'talk')->orderBy('id')->get() as $order) {
            $was = DB::table('order_stage_changes')->where('order_id', $order->id)->where('to_stage', 'talk')
                ->whereNotIn('from_stage', ['talk', 'done'])->orderByDesc('id')->value('from_stage');
            $set = ['stage' => $was ?? 'work'];
            if (!$order->price) {
                $draft = json_decode($order->draft ?? '[]', true);
                $set += [
                    'customer' => $draft['customer'] ?? '', 'phone' => $draft['phone'] ?? '', 'email' => $draft['email'] ?? null,
                    'no_telegram' => (bool) ($draft['no_telegram'] ?? false),
                    'garment' => $draft['garment'] ?? '', 'service' => $draft['service'] ?? 'pattern',
                    'due' => $draft['due'] ?? substr($order->created_at, 0, 10),
                    'price' => $draft['price'] ?? 0, 'deposit' => $draft['deposit'] ?? 0,
                    'cancelled_at' => $order->cancelled_at ?? now(),
                ];
            }
            DB::table('orders')->where('id', $order->id)->update($set);
        }
        foreach (['from_stage', 'to_stage'] as $column) {
            DB::table('order_stage_changes')->whereIn($column, ['talk', 'done'])->update([$column => 'work']);
        }
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn('draft');
            $table->date('due')->nullable(false)->change();
        });
        Schema::table('order_requests', fn (Blueprint $table) => $table->dropColumn('draft'));
    }
};
