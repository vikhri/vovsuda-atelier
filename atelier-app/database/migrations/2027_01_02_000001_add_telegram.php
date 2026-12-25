<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Ник клиента в Telegram без @, см. App\Telegram.
        foreach (['order_requests', 'orders'] as $name) {
            Schema::table($name, function (Blueprint $table) {
                $table->string('telegram', 32)->nullable();
            });
        }
    }

    public function down(): void
    {
        foreach (['orders', 'order_requests'] as $name) {
            Schema::table($name, function (Blueprint $table) {
                $table->dropColumn('telegram');
            });
        }
    }
};
