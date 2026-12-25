<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Прежние стадии работы — теперь одна. Записи истории остаются как были.
        DB::table('orders')->whereIn('stage', ['sewing', 'fixes', 'finishing'])->update(['stage' => 'work']);
        Schema::table('orders', function (Blueprint $table) {
            $table->string('stage')->default('work')->change();
            $table->text('admin_notes')->nullable(); // Мастеру не передаются.
        });
        // Стадию после оплаты меняет программа, без сотрудника.
        Schema::table('order_stage_changes', function (Blueprint $table) {
            $table->foreignId('created_by')->nullable()->change();
        });
        Schema::table('order_requests', function (Blueprint $table) {
            $table->text('notes')->nullable(); // Комментарий мастеру.
            $table->text('admin_notes')->nullable();
        });
    }

    public function down(): void
    {
        DB::table('order_requests')->where('status', 'talk')->update(['status' => 'new']);
        Schema::table('order_requests', function (Blueprint $table) {
            $table->dropColumn(['notes', 'admin_notes']);
        });
        // Автором смены, которую сделала программа, становится тот, кто создал заказ.
        DB::table('order_stage_changes')->whereNull('created_by')->update([
            'created_by' => DB::raw('(select created_by from orders where orders.id = order_stage_changes.order_id)'),
        ]);
        Schema::table('order_stage_changes', function (Blueprint $table) {
            $table->foreignId('created_by')->nullable(false)->change();
        });
        $before = ['prepay' => 'sewing', 'work' => 'sewing', 'fitting' => 'sewing', 'payment' => 'ready'];
        foreach ($before as $new => $old) {
            DB::table('orders')->where('stage', $new)->update(['stage' => $old]);
            DB::table('order_stage_changes')->where('from_stage', $new)->update(['from_stage' => $old]);
            DB::table('order_stage_changes')->where('to_stage', $new)->update(['to_stage' => $old]);
        }
        Schema::table('orders', function (Blueprint $table) {
            $table->string('stage')->default('sewing')->change();
            $table->dropColumn('admin_notes');
        });
    }
};
