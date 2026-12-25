<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // «Заметки и фото»: лента администратора и мастера в карточке заказа.
        Schema::create('order_messages', function (Blueprint $table) {
            $table->id();
            $table->uuid('uuid')->unique(); // Ключ отправки: повтор не создаёт второе сообщение.
            $table->foreignId('order_id')->constrained('orders');
            $table->text('text')->nullable(); // Пусто, если в сообщении только фото или его удалили.
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
            $table->timestamp('deleted_at')->nullable();
        });

        Schema::create('order_message_files', function (Blueprint $table) {
            $table->id();
            $table->foreignId('message_id')->constrained('order_messages');
            $table->string('path'); // Внутри закрытого диска local, вне веб-корня.
            $table->string('name');
            $table->string('mime');
            $table->unsignedInteger('size');
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('order_message_files');
        Schema::dropIfExists('order_messages');
    }
};
